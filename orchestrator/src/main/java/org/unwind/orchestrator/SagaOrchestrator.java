// package org.unwind.orchestrator;

// import org.springframework.amqp.rabbit.core.RabbitTemplate;
// import org.springframework.stereotype.Service;
// import org.springframework.transaction.annotation.Transactional;
// import org.unwind.common.FailStep;
// import org.unwind.common.Messaging;
// import org.unwind.common.command.*;
// import org.unwind.common.event.StepResult;

// import java.math.BigDecimal;
// import java.util.UUID;

// @Service
// public class SagaOrchestrator {

//     private final SagaRepository sagas;
//     private final RabbitTemplate rabbit;
//     private final SagaWebSocketHandler ws;

//     public SagaOrchestrator(SagaRepository sagas, RabbitTemplate rabbit, SagaWebSocketHandler ws) {
//         this.sagas = sagas;
//         this.rabbit = rabbit;
//         this.ws = ws;
//     }

//     @Transactional
//     public String startTransfer(String from, String to, BigDecimal amount, FailStep failStep) {
//         String sagaId = UUID.randomUUID().toString();
//         SagaInstance saga = new SagaInstance(sagaId, from, to, amount, failStep);
//         sagas.save(saga);
//         ws.broadcast(saga);

//         rabbit.convertAndSend(Messaging.EXCHANGE, Messaging.RK_DEBIT,
//                 new DebitCommand(sagaId, from, amount, failStep));

//         return sagaId;
//     }

//     @Transactional
//     public void onStepResult(StepResult result) {
//         SagaInstance saga = sagas.findById(result.sagaId()).orElse(null);
//         if (saga == null) return;

//         switch (result.step()) {
//             case "DEBIT" -> handleDebitResult(saga, result);
//             case "CREDIT" -> handleCreditResult(saga, result);
//             case "LEDGER" -> handleLedgerResult(saga, result);
//             case "REFUND" -> handleRefundResult(saga);
//             case "REVERSE_CREDIT" -> handleReverseResult(saga);
//             default -> { }
//         }
//         sagas.save(saga);
//         ws.broadcast(saga);
//     }

//     private void handleDebitResult(SagaInstance saga, StepResult result) {
//         if (!result.success()) {
//             saga.setState(SagaState.FAILED);
//             saga.setDetail("debit failed: " + result.detail());
//             return;
//         }
//         saga.setState(SagaState.DEBITED);
//         rabbit.convertAndSend(Messaging.EXCHANGE, Messaging.RK_CREDIT,
//                 new CreditCommand(saga.getId(), saga.getToAccount(),
//                         saga.getAmount(), saga.getFailStep()));
//     }

//     private void handleCreditResult(SagaInstance saga, StepResult result) {
//         if (!result.success()) {
//             saga.setState(SagaState.COMPENSATING);
//             saga.setDetail("credit failed, refunding debit: " + result.detail());
//             rabbit.convertAndSend(Messaging.EXCHANGE, Messaging.RK_REFUND,
//                     new RefundCommand(saga.getId(), saga.getFromAccount(), saga.getAmount()));
//             return;
//         }
//         saga.setState(SagaState.CREDITED);
//         rabbit.convertAndSend(Messaging.EXCHANGE, Messaging.RK_LEDGER,
//                 new RecordLedgerCommand(saga.getId(), saga.getFromAccount(),
//                         saga.getToAccount(), saga.getAmount(), saga.getFailStep()));
//     }

//     private void handleLedgerResult(SagaInstance saga, StepResult result) {
//         if (!result.success()) {
//             saga.setState(SagaState.COMPENSATING);
//             saga.setDetail("ledger failed, unwinding: " + result.detail());
//             rabbit.convertAndSend(Messaging.EXCHANGE, Messaging.RK_REVERSE_CREDIT,
//                     new ReverseCreditCommand(saga.getId(), saga.getToAccount(), saga.getAmount()));
//             rabbit.convertAndSend(Messaging.EXCHANGE, Messaging.RK_REFUND,
//                     new RefundCommand(saga.getId(), saga.getFromAccount(), saga.getAmount()));
//             return;
//         }
//         saga.setState(SagaState.COMPLETED);
//         saga.setDetail("transfer complete");
//     }

//     private void handleRefundResult(SagaInstance saga) {
//         saga.setState(SagaState.FAILED);
//         saga.setDetail(saga.getDetail() + " | refund done");
//     }

//     private void handleReverseResult(SagaInstance saga) {
//         saga.setDetail(saga.getDetail() + " | credit reversed");
//     }
// }

package org.unwind.orchestrator;

import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.unwind.common.FailStep;
import org.unwind.common.Messaging;
import org.unwind.common.command.*;
import org.unwind.common.event.StepResult;

import java.math.BigDecimal;
import java.util.UUID;

@Service
public class SagaOrchestrator {

    private final SagaRepository sagas;
    private final RabbitTemplate rabbit;
    private final SagaWebSocketHandler ws;

    public SagaOrchestrator(
            SagaRepository sagas,
            RabbitTemplate rabbit,
            SagaWebSocketHandler ws) {
        this.sagas = sagas;
        this.rabbit = rabbit;
        this.ws = ws;
    }

    @Transactional
    public String startTransfer(
            String from,
            String to,
            BigDecimal amount,
            FailStep failStep) {

        if (from == null || to == null || from.equals(to)) {
            throw new IllegalArgumentException(
                    "Source and destination accounts must be different");
        }

        if (amount == null || amount.compareTo(BigDecimal.ZERO) <= 0) {
            throw new IllegalArgumentException(
                    "Transfer amount must be positive");
        }

        String sagaId = UUID.randomUUID().toString();

        SagaInstance saga =
                new SagaInstance(sagaId, from, to, amount, failStep);

        sagas.save(saga);
        ws.broadcast(saga);

        publishCommand(Messaging.RK_DEBIT,
                new DebitCommand(sagaId, from, amount, failStep),
                sagaId, "DEBIT");

        return sagaId;
    }

    @Transactional
    public void onStepResult(StepResult result) {
        SagaInstance saga =
                sagas.findById(result.sagaId()).orElse(null);

        if (saga == null) {
            return;
        }

        switch (result.step()) {
            case "DEBIT" -> {
                if (saga.getState() == SagaState.STARTED) {
                    handleDebitResult(saga, result);
                }
            }

            case "CREDIT" -> {
                if (saga.getState() == SagaState.DEBITED) {
                    handleCreditResult(saga, result);
                }
            }

            case "LEDGER" -> {
                if (saga.getState() == SagaState.CREDITED) {
                    handleLedgerResult(saga, result);
                }
            }

            case "REVERSE_CREDIT" -> {
                if (saga.getState() == SagaState.REVERSING_CREDIT) {
                    handleReverseResult(saga, result);
                }
            }

            case "REFUND" -> {
                if (saga.getState() == SagaState.REFUNDING_DEBIT) {
                    handleRefundResult(saga, result);
                }
                // A refund following a credit failure starts directly
                // from COMPENSATING in the previous design. The new
                // state machine uses REFUNDING_DEBIT consistently.
            }

            default -> {
                return;
            }
        }

        sagas.save(saga);
        ws.broadcast(saga);
    }

    private void handleDebitResult(
            SagaInstance saga,
            StepResult result) {

        if (!result.success()) {
            saga.setState(SagaState.FAILED);
            saga.setDetail("Debit failed: " + result.detail());
            return;
        }

        saga.setState(SagaState.DEBITED);
        saga.setDetail("Debit successful");

        publishCommand(Messaging.RK_CREDIT,
                new CreditCommand(
                        saga.getId(),
                        saga.getToAccount(),
                        saga.getAmount(),
                        saga.getFailStep()),
                saga.getId(), "CREDIT");
    }

    private void handleCreditResult(
            SagaInstance saga,
            StepResult result) {

        if (!result.success()) {
            saga.setState(SagaState.REFUNDING_DEBIT);
            saga.setDetail(
                    "Credit failed: " + result.detail()
                    + ". Refunding sender.");

            sendRefund(saga);
            return;
        }

        saga.setState(SagaState.CREDITED);
        saga.setDetail("Credit successful");

        publishCommand(Messaging.RK_LEDGER,
                new RecordLedgerCommand(
                        saga.getId(),
                        saga.getFromAccount(),
                        saga.getToAccount(),
                        saga.getAmount(),
                        saga.getFailStep()),
                saga.getId(), "LEDGER");
    }

    private void handleLedgerResult(
            SagaInstance saga,
            StepResult result) {

        if (!result.success()) {
            saga.setState(SagaState.REVERSING_CREDIT);
            saga.setDetail(
                    "Ledger failed: " + result.detail()
                    + ". Reversing recipient credit.");

            publishCommand(Messaging.RK_REVERSE_CREDIT,
                    new ReverseCreditCommand(
                            saga.getId(),
                            saga.getToAccount(),
                            saga.getAmount()),
                    saga.getId(), "REVERSE_CREDIT");
            return;
        }

        saga.setState(SagaState.COMPLETED);
        saga.setDetail("Transfer completed successfully");
    }

    private void handleReverseResult(
            SagaInstance saga,
            StepResult result) {

        if (!result.success()) {
            saga.setState(SagaState.COMPENSATION_FAILED);
            saga.setDetail(
                    saga.getDetail()
                    + " | Credit reversal failed: " + result.detail());
            return;
        }

        saga.setState(SagaState.REFUNDING_DEBIT);
        saga.setDetail(
                saga.getDetail()
                + " | Recipient credit reversed. Refunding sender.");

        sendRefund(saga);
    }

    private void handleRefundResult(
            SagaInstance saga,
            StepResult result) {

        if (!result.success()) {
            saga.setState(SagaState.COMPENSATION_FAILED);
            saga.setDetail(
                    saga.getDetail()
                    + " | Sender refund failed: " + result.detail());
            return;
        }

        saga.setState(SagaState.COMPENSATED);
        saga.setDetail(
                saga.getDetail()
                + " | Sender refund successful. Compensation complete.");
    }

    private void publishCommand(String routingKey, Object command, String sagaId, String step) {
        rabbit.convertAndSend(Messaging.EXCHANGE, routingKey, command);

        boolean ledgerCommand = Messaging.RK_LEDGER.equals(routingKey);
        emitEvent(new org.unwind.common.event.ExecutionEvent(
                sagaId, "COMMAND_PUBLISHED", "Orchestrator",
                ledgerCommand ? "Ledger Service" : "Account Service",
                ledgerCommand ? Messaging.Q_LEDGER : Messaging.Q_ACCOUNT,
                step, "SENT", "Command published to RabbitMQ",
                null, null, null, null, null, null,
                java.time.Instant.now().toString()));
    }

    private void emitEvent(org.unwind.common.event.ExecutionEvent event) {
        try {
            rabbit.convertAndSend(
                    Messaging.EXCHANGE, Messaging.RK_EXECUTION_EVENT, event);
        } catch (Exception ex) {
            System.err.println("Could not publish execution event: " + ex.getMessage());
        }
    }

    private void sendRefund(SagaInstance saga) {
        publishCommand(Messaging.RK_REFUND,
                new RefundCommand(
                        saga.getId(),
                        saga.getFromAccount(),
                        saga.getAmount()),
                saga.getId(), "REFUND");
    }
}
