package org.unwind.account;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.module.paramnames.ParameterNamesModule;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.unwind.common.FailStep;
import org.unwind.common.Messaging;
import org.unwind.common.command.*;
import org.unwind.common.event.StepResult;

import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;

@Component
public class AccountListener {

    private final AccountRepository accounts;
    private final ProcessedOperationRepository processedOperations;
    private final RabbitTemplate rabbit;

    private final ObjectMapper mapper = new ObjectMapper()
            .registerModule(new ParameterNamesModule());

    public AccountListener(
            AccountRepository accounts,
            ProcessedOperationRepository processedOperations,
            RabbitTemplate rabbit) {
        this.accounts = accounts;
        this.processedOperations = processedOperations;
        this.rabbit = rabbit;
    }

    @RabbitListener(queues = Messaging.Q_ACCOUNT)
    @Transactional
    public void onMessage(Message message) {
        String routingKey =
                message.getMessageProperties().getReceivedRoutingKey();
        String body = new String(message.getBody(), StandardCharsets.UTF_8);

        try {
            switch (routingKey) {
                case Messaging.RK_DEBIT ->
                        processDebit(mapper.readValue(body, DebitCommand.class));
                case Messaging.RK_CREDIT ->
                        processCredit(mapper.readValue(body, CreditCommand.class));
                case Messaging.RK_REFUND ->
                        processRefund(mapper.readValue(body, RefundCommand.class));
                case Messaging.RK_REVERSE_CREDIT ->
                        processReverse(mapper.readValue(body, ReverseCreditCommand.class));
                default -> throw new IllegalArgumentException(
                        "Unknown account routing key: " + routingKey);
            }
        } catch (Exception e) {
            e.printStackTrace();
            throw new AmqpRejectAndDontRequeueException(
                    "Account processing failed", e);
        }
    }

    private void processDebit(DebitCommand cmd) {
        processOnce(cmd.sagaId(), "DEBIT", () -> {
            Account acct = accounts.findById(cmd.fromAccount()).orElse(null);

            if (acct == null)
                return failed("account not found", cmd.fromAccount(), cmd.amount(), null);

            BigDecimal before = acct.getBalance();

            if (cmd.failStep() == FailStep.DEBIT)
                return failed("injected failure", acct.getId(), cmd.amount(), before);

            if (before.compareTo(cmd.amount()) < 0)
                return failed("insufficient funds", acct.getId(), cmd.amount(), before);

            BigDecimal after = before.subtract(cmd.amount());
            acct.setBalance(after);
            accounts.save(acct);

            return succeeded("debited " + cmd.amount(), acct.getId(),
                    cmd.amount(), before, after);
        });
    }

    private void processCredit(CreditCommand cmd) {
        processOnce(cmd.sagaId(), "CREDIT", () -> {
            Account acct = accounts.findById(cmd.toAccount()).orElse(null);

            if (acct == null)
                return failed("account not found", cmd.toAccount(), cmd.amount(), null);

            BigDecimal before = acct.getBalance();

            if (cmd.failStep() == FailStep.CREDIT)
                return failed("injected failure", acct.getId(), cmd.amount(), before);

            BigDecimal after = before.add(cmd.amount());
            acct.setBalance(after);
            accounts.save(acct);

            return succeeded("credited " + cmd.amount(), acct.getId(),
                    cmd.amount(), before, after);
        });
    }

    private void processRefund(RefundCommand cmd) {
        processOnce(cmd.sagaId(), "REFUND", () -> {
            Account acct = accounts.findById(cmd.fromAccount()).orElse(null);

            if (acct == null)
                return failed("source account not found", cmd.fromAccount(), cmd.amount(), null);

            BigDecimal before = acct.getBalance();
            BigDecimal after = before.add(cmd.amount());
            acct.setBalance(after);
            accounts.save(acct);

            return succeeded("refunded " + cmd.amount(), acct.getId(),
                    cmd.amount(), before, after);
        });
    }

    private void processReverse(ReverseCreditCommand cmd) {
        processOnce(cmd.sagaId(), "REVERSE_CREDIT", () -> {
            Account acct = accounts.findById(cmd.toAccount()).orElse(null);

            if (acct == null)
                return failed("destination account not found", cmd.toAccount(), cmd.amount(), null);

            BigDecimal before = acct.getBalance();

            if (before.compareTo(cmd.amount()) < 0)
                return failed("insufficient balance to reverse credit",
                        acct.getId(), cmd.amount(), before);

            BigDecimal after = before.subtract(cmd.amount());
            acct.setBalance(after);
            accounts.save(acct);

            return succeeded("reversed " + cmd.amount(), acct.getId(),
                    cmd.amount(), before, after);
        });
    }

    private OperationOutcome failed(
            String detail, String accountId, BigDecimal amount, BigDecimal balance) {
        return new OperationOutcome(false, detail, accountId, amount, balance, balance);
    }

    private OperationOutcome succeeded(
            String detail, String accountId, BigDecimal amount,
            BigDecimal before, BigDecimal after) {
        return new OperationOutcome(true, detail, accountId, amount, before, after);
    }

    private void processOnce(
            String sagaId, String operationType, Operation action) {

        String operationKey = sagaId + ":" + operationType;

        ProcessedOperation existing =
                processedOperations.findById(operationKey).orElse(null);

        if (existing != null) {
            scheduleReply(existing.getSagaId(), existing.getOperationType(),
                    existing.isSuccess(), existing.getDetail());
            return;
        }

        OperationOutcome outcome = action.execute();

        processedOperations.save(new ProcessedOperation(
                operationKey,
                sagaId,
                operationType,
                outcome.success(),
                outcome.detail(),
                outcome.accountId(),
                outcome.amount(),
                outcome.balanceBefore(),
                outcome.balanceAfter()
        ));

        scheduleReply(sagaId, operationType,
                outcome.success(), outcome.detail());
    }

    private void scheduleReply(
            String sagaId, String step, boolean success, String detail) {

        if (!TransactionSynchronizationManager.isSynchronizationActive())
            throw new IllegalStateException("No active transaction");

        TransactionSynchronizationManager.registerSynchronization(
                new TransactionSynchronization() {
                    @Override
                    public void afterCommit() {
                        rabbit.convertAndSend(
                                Messaging.EXCHANGE,
                                Messaging.RK_REPLY,
                                new StepResult(sagaId, step, success, detail));
                    }
                });
    }

    private record OperationOutcome(
            boolean success,
            String detail,
            String accountId,
            BigDecimal amount,
            BigDecimal balanceBefore,
            BigDecimal balanceAfter) {}

    @FunctionalInterface
    private interface Operation {
        OperationOutcome execute();
    }
}