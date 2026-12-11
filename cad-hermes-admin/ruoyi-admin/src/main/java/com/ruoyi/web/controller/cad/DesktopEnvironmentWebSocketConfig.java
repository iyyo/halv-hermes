package com.ruoyi.web.controller.cad;

import java.util.Map;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.task.TaskExecutor;
import org.springframework.scheduling.concurrent.ThreadPoolTaskExecutor;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.HandshakeInterceptor;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.web.socket.WebSocketHandler;

/** Exposes one license-checked binary channel for each Desktop Session workspace. */
@Configuration
@EnableWebSocket
public class DesktopEnvironmentWebSocketConfig implements WebSocketConfigurer
{
    private final DesktopEnvironmentWebSocketHandler handler;
    public DesktopEnvironmentWebSocketConfig(DesktopEnvironmentWebSocketHandler handler)
    {
        this.handler = handler;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry)
    {
        registry.addHandler(handler, "/cad/desktop/environment")
            .addInterceptors(new AuthorizationHandshake(handler));
    }

    @Bean
    public static TaskExecutor desktopEnvironmentExecutor()
    {
        ThreadPoolTaskExecutor executor = new ThreadPoolTaskExecutor();
        executor.setCorePoolSize(4);
        executor.setMaxPoolSize(64);
        executor.setQueueCapacity(0);
        executor.setThreadNamePrefix("cad-environment-");
        executor.initialize();
        return executor;
    }

    private static final class AuthorizationHandshake implements HandshakeInterceptor
    {
        private final DesktopEnvironmentWebSocketHandler handler;

        AuthorizationHandshake(DesktopEnvironmentWebSocketHandler handler)
        {
            this.handler = handler;
        }

        @Override
        public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response,
            WebSocketHandler ignored, Map<String, Object> attributes)
        {
            if (handler.authorize(request, attributes))
            {
                return true;
            }
            response.setStatusCode(HttpStatus.FORBIDDEN);
            return false;
        }

        @Override
        public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response,
            WebSocketHandler ignored, Exception failure)
        {
        }
    }
}
