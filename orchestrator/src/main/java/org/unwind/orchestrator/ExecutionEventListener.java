package org.unwind.orchestrator;

import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.stereotype.Component;
import org.unwind.common.Messaging;
import org.unwind.common.event.ExecutionEvent;

@Component
public class ExecutionEventListener {

    private final ExecutionEventWebSocketHandler handler;

    public ExecutionEventListener(ExecutionEventWebSocketHandler handler) {
        this.handler = handler;
    }

    @RabbitListener(queues = Messaging.Q_EXECUTION_EVENTS)
    public void onEvent(ExecutionEvent event) {
        handler.broadcast(event);
    }
}