package org.unwind.ledger;

import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.unwind.common.FailStep;
import org.unwind.common.Messaging;
import org.unwind.common.command.RecordLedgerCommand;
import org.unwind.common.event.StepResult;
import org.unwind.common.event.ExecutionEvent;

import java.time.Instant;
import java.util.UUID;

@Component
public class LedgerListener {

    private final LedgerRepository ledger;
    private final RabbitTemplate rabbit;

    public LedgerListener(LedgerRepository ledger, RabbitTemplate rabbit) {
        this.ledger = ledger;
        this.rabbit = rabbit;
    }

    @RabbitListener(queues = Messaging.Q_LEDGER)
    @Transactional
    public void onMessage(RecordLedgerCommand cmd) {
        emit(new ExecutionEvent(
                cmd.sagaId(), "COMMAND_CONSUMED", "RabbitMQ", "Ledger Service",
                Messaging.Q_LEDGER, "LEDGER", "RECEIVED",
                "Ledger service consumed command", null,
                cmd.fromAccount(), cmd.toAccount(), cmd.amount(),
                null, null, Instant.now().toString()));

        if (cmd.failStep() == FailStep.LEDGER) {
            emit(new ExecutionEvent(
                    cmd.sagaId(), "OPERATION_PROCESSED", "Ledger Service",
                    "PostgreSQL", Messaging.Q_LEDGER, "LEDGER", "FAILED",
                    "injected failure", null, cmd.fromAccount(),
                    cmd.toAccount(), cmd.amount(), null, null,
                    Instant.now().toString()));
            reply(cmd.sagaId(), false, "injected failure");
            return;
        }
        LedgerEntry entry = new LedgerEntry(
                UUID.randomUUID().toString(),
                cmd.sagaId(),
                cmd.fromAccount(),
                cmd.toAccount(),
                cmd.amount(),
                Instant.now()
        );
        ledger.save(entry);
        emit(new ExecutionEvent(
                cmd.sagaId(), "OPERATION_PROCESSED", "Ledger Service",
                "PostgreSQL", Messaging.Q_LEDGER, "LEDGER", "SUCCESS",
                "Ledger entry saved: " + cmd.amount(), null,
                cmd.fromAccount(), cmd.toAccount(), cmd.amount(),
                null, null, Instant.now().toString()));
        reply(cmd.sagaId(), true, "recorded " + cmd.amount());
    }

    private void emit(ExecutionEvent event) {
        try {
            rabbit.convertAndSend(
                    Messaging.EXCHANGE, Messaging.RK_EXECUTION_EVENT, event);
        } catch (Exception ex) {
            System.err.println("Could not publish execution event: " + ex.getMessage());
        }
    }

    private void reply(String sagaId, boolean success, String detail) {
        rabbit.convertAndSend(
                Messaging.EXCHANGE,
                Messaging.RK_REPLY,
                new StepResult(sagaId, "LEDGER", success, detail)
        );

        emit(new ExecutionEvent(
                sagaId, "REPLY_PUBLISHED", "Ledger Service", "Orchestrator",
                Messaging.Q_REPLY, "LEDGER", "SENT", detail,
                null, null, null, null, null, null,
                Instant.now().toString()));
    }
}