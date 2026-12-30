package org.unwind.orchestrator;

import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;

@Configuration
@EnableWebSocket
public class WebSocketConfig implements WebSocketConfigurer {

    private final SagaWebSocketHandler handler;
    private final ExecutionEventWebSocketHandler eventHandler;

    public WebSocketConfig(
            SagaWebSocketHandler handler,
            ExecutionEventWebSocketHandler eventHandler) {
        this.handler = handler;
        this.eventHandler = eventHandler;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(handler, "/ws/sagas").setAllowedOrigins("*");
        registry.addHandler(eventHandler, "/ws/events").setAllowedOrigins("*");
    }
}