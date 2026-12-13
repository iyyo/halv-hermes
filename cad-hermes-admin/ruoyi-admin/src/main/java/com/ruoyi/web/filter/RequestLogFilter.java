package com.ruoyi.web.filter;

import java.io.IOException;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import jakarta.servlet.AsyncEvent;
import jakarta.servlet.AsyncListener;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/** Request correlation and completion diagnostics. @author wwj */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class RequestLogFilter extends OncePerRequestFilter
{
    private static final Logger LOG = LoggerFactory.getLogger(RequestLogFilter.class);

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
        throws ServletException, IOException
    {
        String incoming = request.getHeader("X-Request-Id");
        String id = incoming != null && incoming.matches("[A-Za-z0-9_-]{16,64}")
            ? incoming : UUID.randomUUID().toString();
        response.setHeader("X-Request-Id", id);
        long start = System.nanoTime();
        AtomicBoolean completed = new AtomicBoolean();
        String method = request.getMethod();
        String path = request.getRequestURI().replaceAll("[\\r\\n\\t]", "_");
        Runnable finish = () -> {
            if (completed.compareAndSet(false, true))
                LOG.info("request_end requestId={} method={} path={} status={} durationMs={}",
                    id, method, path, response.getStatus(), (System.nanoTime() - start) / 1_000_000);
        };
        String previous = MDC.get("requestId");
        MDC.put("requestId", id);
        LOG.info("request_start method={} path={}", method, path);
        try
        {
            chain.doFilter(request, response);
        }
        catch (IOException | ServletException | RuntimeException exception)
        {
            LOG.error("request_failed type={} frames={}", exception.getClass().getName(),
                java.util.Arrays.toString(exception.getStackTrace()));
            throw exception;
        }
        finally
        {
            try
            {
                if (request.isAsyncStarted())
                {
                    request.getAsyncContext().addListener(new AsyncListener()
                    {
                        public void onComplete(AsyncEvent event) { finish.run(); }
                        public void onTimeout(AsyncEvent event) { LOG.warn("request_timeout requestId={}", id); }
                        public void onError(AsyncEvent event)
                        {
                            LOG.warn("request_async_error requestId={} type={}", id,
                                event.getThrowable() == null ? "unknown" : event.getThrowable().getClass().getName());
                        }
                        public void onStartAsync(AsyncEvent event) { event.getAsyncContext().addListener(this); }
                    });
                }
                else finish.run();
            }
            catch (IllegalStateException completedDuringRegistration) { finish.run(); }
            finally
            {
                if (previous == null) MDC.remove("requestId");
                else MDC.put("requestId", previous);
            }
        }
    }
}
