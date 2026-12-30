package org.unwind.orchestrator;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import org.unwind.common.event.ExecutionEvent;

import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;

@Component
public class ExecutionEventWebSocketHandler extends TextWebSocketHandler {

    private final Set<WebSocketSession> sessions = new CopyOnWriteArraySet<>();
    private final ObjectMapper mapper = new ObjectMapper();

    @Override
    public void afterConnectionEstablished(WebSocketSession session) {
        sessions.add(session);
    }

    @Override
    public void afterConnectionClosed(
            WebSocketSession session,
            org.springframework.web.socket.CloseStatus status) {
        sessions.remove(session);
    }

    public void broadcast(ExecutionEvent event) {
        try {
            TextMessage message =
                    new TextMessage(mapper.writeValueAsString(event));

            for (WebSocketSession session : sessions) {
                try {
                    if (session.isOpen()) {
                        session.sendMessage(message);
                    } else {
                        sessions.remove(session);
                    }
                } catch (Exception ex) {
                    sessions.remove(session);
                }
            }
        } catch (Exception ex) {
            System.err.println(
                    "Could not broadcast execution event: " + ex.getMessage());
        }
    }
}