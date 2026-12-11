package com.ruoyi.web.controller.cad;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.task.TaskExecutor;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.BinaryMessage;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.BinaryWebSocketHandler;
import org.springframework.web.util.UriComponentsBuilder;

/** Runs the DSH daemon in a restricted Docker container and bridges its stdio to one WebSocket. */
@Component
public class DesktopEnvironmentWebSocketHandler extends BinaryWebSocketHandler
{
    private static final Logger LOG = LoggerFactory.getLogger(DesktopEnvironmentWebSocketHandler.class);
    private static final String WORKSPACE_ATTRIBUTE = "workspace";
    private static final int MAX_QUEUED_MESSAGES = 64;
    private static final String INPUT_ATTRIBUTE = "input";
    private static final String TERMINAL_ATTRIBUTE = "terminal";
    private static final String CONNECTION_ATTRIBUTE = "connection";
    private final DesktopKeys keys;
    private final TaskExecutor executor;
    private final ConcurrentMap<String, WebSocketSession> owners = new ConcurrentHashMap<>();
    private final ConcurrentMap<String, WebSocketSession> terminals = new ConcurrentHashMap<>();
    private final String docker;
    private final String image;
    private final String daemonPath;

    public DesktopEnvironmentWebSocketHandler(DesktopKeys keys,
        @Qualifier("desktopEnvironmentExecutor") TaskExecutor desktopEnvironmentExecutor,
        @Value("${cad.desktop.environment.docker:docker}") String docker,
        @Value("${cad.desktop.environment.image:halv-cad-environment:local}") String image,
        @Value("${cad.desktop.environment.daemon-path:}") String daemonPath)
    {
        this.keys = keys;
        this.executor = desktopEnvironmentExecutor;
        this.docker = docker;
        this.image = image;
        this.daemonPath = daemonPath;
    }

    boolean authorize(ServerHttpRequest request, Map<String, Object> attributes)
    {
        String key = request.getHeaders().getFirst("X-Cad-Desktop-Key");
        String device = request.getHeaders().getFirst("X-Cad-Desktop-Device");
        var query = UriComponentsBuilder.fromUri(request.getURI()).build().getQueryParams();
        String workspace = query.getFirst("workspace");
        if (!keys.accepts(key, device) || workspace == null || !workspace.matches("[a-f0-9]{64}")) return false;
        attributes.put(WORKSPACE_ATTRIBUTE, volumeName(key, workspace));
        attributes.put(INPUT_ATTRIBUTE, new InputQueue());
        attributes.put(TERMINAL_ATTRIBUTE, "1".equals(query.getFirst("terminal")));
        return true;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws IOException
    {
        session.setBinaryMessageSizeLimit(64 * 1024);
        String volume = (String) session.getAttributes().get(WORKSPACE_ATTRIBUTE);
        if (volume != null && Boolean.TRUE.equals(session.getAttributes().get(TERMINAL_ATTRIBUTE)))
        {
            openTerminal(session, volume);
            return;
        }
        if (volume == null || !claimWorkspace(volume, session))
        {
            session.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        try
        {
            executor.execute(() -> serve(session, volume));
        }
        catch (RuntimeException failure)
        {
            releaseWorkspace(volume, session);
            session.close(CloseStatus.SERVICE_OVERLOAD);
        }
    }

    private void openTerminal(WebSocketSession session, String volume) throws IOException
    {
        WebSocketSession owner = owners.get(volume);
        if (owner == null || !owner.isOpen() || !(owner.getAttributes().get(CONNECTION_ATTRIBUTE) instanceof Bridge bridge)
            || terminals.putIfAbsent(volume, session) != null)
        {
            session.close(CloseStatus.POLICY_VIOLATION);
            return;
        }
        try { executor.execute(() -> serveTerminal(session, volume, bridge.container)); }
        catch (RuntimeException failure)
        {
            terminals.remove(volume, session);
            session.close(CloseStatus.SERVICE_OVERLOAD);
        }
    }

    private void serveTerminal(WebSocketSession session, String volume, String container)
    {
        try
        {
            if (!session.isOpen()) return;
            Process process = new ProcessBuilder(docker, "exec", "-i", "--user", "65534:65534", "--workdir",
                "/workspace", container, "python3", "/opt/halv/terminal.py")
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
            connect(session, new Bridge(session, process, null));
        }
        catch (IOException | RuntimeException failure)
        {
            LOG.warn("HALV CAD terminal could not start", failure);
            close(session, CloseStatus.SERVER_ERROR);
        }
        finally { terminals.remove(volume, session); }
    }

    private boolean claimWorkspace(String volume, WebSocketSession session)
    {
        long deadline = System.nanoTime() + java.util.concurrent.TimeUnit.SECONDS.toNanos(5);
        synchronized (owners)
        {
            while (session.isOpen())
            {
                if (owners.putIfAbsent(volume, session) == null) return true;
                long remaining = deadline - System.nanoTime();
                if (remaining <= 0) return false;
                try
                {
                    java.util.concurrent.TimeUnit.NANOSECONDS.timedWait(owners, remaining);
                }
                catch (InterruptedException failure)
                {
                    Thread.currentThread().interrupt();
                    return false;
                }
            }
        }
        return false;
    }

    private void releaseWorkspace(String volume, WebSocketSession session)
    {
        synchronized (owners)
        {
            if (owners.remove(volume, session)) owners.notifyAll();
        }
    }

    @Override
    protected void handleBinaryMessage(WebSocketSession session, BinaryMessage message) throws IOException
    {
        Object state = session.getAttributes().get(INPUT_ATTRIBUTE);
        if (!(state instanceof InputQueue input))
        {
            session.close(CloseStatus.SERVER_ERROR);
            return;
        }
        ByteBuffer payload = message.getPayload().slice();
        if (!payload.hasRemaining()) return;
        byte[] bytes = new byte[payload.remaining()];
        payload.get(bytes);
        if (!input.messages.offer(bytes)) session.close(CloseStatus.TOO_BIG_TO_PROCESS);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status)
    {
        Object state = session.getAttributes().get(CONNECTION_ATTRIBUTE);
        if (state instanceof Bridge bridge) bridge.stop();
    }

    private void serve(WebSocketSession session, String volume)
    {
        if (daemonPath == null || daemonPath.isBlank() || image == null || image.isBlank())
        {
            LOG.warn("HALV CAD execution image or daemon path is missing");
            close(session, CloseStatus.SERVER_ERROR);
            releaseWorkspace(volume, session);
            return;
        }
        try
        {
            Path daemon = Path.of(daemonPath).toAbsolutePath().normalize();
            if (!Files.isRegularFile(daemon)) throw new IOException("execution daemon is unavailable");
            if (!session.isOpen()) return;
            createVolume(volume);
            if (!session.isOpen()) return;
            String container = "halv-cad-" + UUID.randomUUID().toString().replace("-", "");
            Process process = new ProcessBuilder(command(volume, daemon, container)).redirectError(ProcessBuilder.Redirect.INHERIT).start();
            connect(session, new Bridge(session, process, container));
        }
        catch (IOException | InterruptedException | RuntimeException failure)
        {
            if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
            LOG.warn("HALV CAD execution environment could not start", failure);
            close(session, CloseStatus.SERVER_ERROR);
        }
        finally
        {
            releaseWorkspace(volume, session);
        }
    }

    private void connect(WebSocketSession session, Bridge bridge)
    {
        session.getAttributes().put(CONNECTION_ATTRIBUTE, bridge);
        if (!session.isOpen())
        {
            bridge.stop();
            return;
        }
        try { executor.execute(bridge::writeInput); }
        catch (RuntimeException failure)
        {
            bridge.stop();
            close(session, CloseStatus.SERVICE_OVERLOAD);
            return;
        }
        bridge.readOutput();
    }

    private List<String> command(String volume, Path daemon, String container)
    {
        return List.of(docker, "run", "--pull", "never", "--rm", "--init", "-i", "--name", container, "--network", "none",
            "--read-only", "--security-opt", "no-new-privileges", "--security-opt", "seccomp=unconfined",
            "--cap-drop", "ALL", "--pids-limit", "128", "--memory", "1g", "--cpus", "2",
            "--user", "65534:65534", "--tmpfs", "/tmp:rw,noexec,nosuid,size=64m",
            "--mount", "type=volume,source=" + volume + ",target=/workspace",
            "--mount", "type=bind,source=" + daemon + ",target=/dsh/daemon.js,readonly",
            "--workdir", "/workspace", image, "node", "/dsh/daemon.js", "serve", "--stdio", "--ripgrep", "/usr/bin/rg");
    }

    private void createVolume(String volume) throws IOException, InterruptedException
    {
        Process process = new ProcessBuilder(docker, "volume", "create", volume)
            .redirectOutput(ProcessBuilder.Redirect.DISCARD).redirectError(ProcessBuilder.Redirect.DISCARD).start();
        try
        {
            if (!process.waitFor(15, java.util.concurrent.TimeUnit.SECONDS)) throw new IOException("Docker volume creation timed out");
            if (process.exitValue() != 0) throw new IOException("Docker volume creation failed");
        }
        finally
        {
            if (process.isAlive()) process.destroyForcibly();
        }
    }

    private static String volumeName(String key, String workspace)
    {
        try
        {
            byte[] value = MessageDigest.getInstance("SHA-256").digest((key + ":" + workspace).getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            return "halv_cad_" + HexFormat.of().formatHex(value, 0, 24);
        }
        catch (NoSuchAlgorithmException failure)
        {
            throw new IllegalStateException("SHA-256 is unavailable", failure);
        }
    }

    private static void close(WebSocketSession session, CloseStatus status)
    {
        try { if (session.isOpen()) session.close(status); }
        catch (IOException ignored)
        {
            // The peer has already closed the connection.
        }
    }

    private static final class InputQueue
    {
        private final ArrayBlockingQueue<byte[]> messages = new ArrayBlockingQueue<>(MAX_QUEUED_MESSAGES);
    }

    private final class Bridge
    {
        private final WebSocketSession session;
        private final Process process;
        private final String container;
        private final InputQueue input;
        private boolean stopping;

        Bridge(WebSocketSession session, Process process, String container)
        {
            this.session = session;
            this.process = process;
            this.container = container;
            this.input = (InputQueue) session.getAttributes().get(INPUT_ATTRIBUTE);
        }

        void writeInput()
        {
            try (var output = process.getOutputStream())
            {
                while (session.isOpen() && process.isAlive())
                {
                    byte[] bytes = input.messages.take();
                    if (bytes.length == 0) return;
                    output.write(bytes);
                    output.flush();
                }
            }
            catch (IOException | InterruptedException failure)
            {
                if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
                close(session, CloseStatus.SERVER_ERROR);
                stop();
            }
        }

        void readOutput()
        {
            try (var source = process.getInputStream())
            {
                byte[] buffer = new byte[64 * 1024];
                int count;
                while ((count = source.read(buffer)) >= 0)
                {
                    if (count == 0) continue;
                    session.sendMessage(new BinaryMessage(java.util.Arrays.copyOf(buffer, count)));
                }
                int exitCode = process.waitFor(2, java.util.concurrent.TimeUnit.SECONDS) ? process.exitValue() : -1;
                if (exitCode != 0 && session.isOpen()) LOG.warn("HALV CAD execution daemon exited with code {}", exitCode);
                close(session, exitCode == 0 ? CloseStatus.NORMAL : CloseStatus.SERVER_ERROR);
            }
            catch (IOException | InterruptedException failure)
            {
                if (failure instanceof InterruptedException) Thread.currentThread().interrupt();
                close(session, CloseStatus.SERVER_ERROR);
            }
            finally
            {
                stop();
            }
        }

        synchronized void stop()
        {
            if (stopping) return;
            stopping = true;
            input.messages.clear();
            input.messages.offer(new byte[0]);
            try
            {
                if (container == null)
                {
                    if (process.waitFor(2, java.util.concurrent.TimeUnit.SECONDS)) return;
                    process.destroy();
                    return;
                }
                Process stop = new ProcessBuilder(docker, "stop", "--time", "2", container)
                    .redirectError(ProcessBuilder.Redirect.DISCARD).start();
                if (!stop.waitFor(4, java.util.concurrent.TimeUnit.SECONDS)) stop.destroyForcibly();
            }
            catch (IOException failure)
            {
                process.destroy();
            }
            catch (InterruptedException failure)
            {
                Thread.currentThread().interrupt();
                process.destroyForcibly();
            }
            finally
            {
                if (process.isAlive()) process.destroyForcibly();
            }
        }
    }
}
