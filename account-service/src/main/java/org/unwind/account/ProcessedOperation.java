package org.unwind.account;

import jakarta.persistence.*;
import java.math.BigDecimal;
import java.time.Instant;

@Entity
@Table(name = "processed_operations", schema = "accounts")
public class ProcessedOperation {

    @Id
    @Column(name = "operation_key", nullable = false, updatable = false)
    private String operationKey;

    @Column(name = "saga_id", nullable = false, updatable = false)
    private String sagaId;

    @Column(name = "operation_type", nullable = false, updatable = false)
    private String operationType;

    @Column(name = "account_id")
    private String accountId;

    @Column(precision = 19, scale = 2)
    private BigDecimal amount;

    @Column(name = "balance_before", precision = 19, scale = 2)
    private BigDecimal balanceBefore;

    @Column(name = "balance_after", precision = 19, scale = 2)
    private BigDecimal balanceAfter;

    @Column(nullable = false)
    private boolean success;

    private String detail;

    @Column(name = "processed_at", nullable = false, updatable = false)
    private Instant processedAt;

    protected ProcessedOperation() {}

    public ProcessedOperation(
            String operationKey,
            String sagaId,
            String operationType,
            boolean success,
            String detail,
            String accountId,
            BigDecimal amount,
            BigDecimal balanceBefore,
            BigDecimal balanceAfter) {

        this.operationKey = operationKey;
        this.sagaId = sagaId;
        this.operationType = operationType;
        this.success = success;
        this.detail = detail;
        this.accountId = accountId;
        this.amount = amount;
        this.balanceBefore = balanceBefore;
        this.balanceAfter = balanceAfter;
        this.processedAt = Instant.now();
    }

    public String getOperationKey() { return operationKey; }
    public String getSagaId() { return sagaId; }
    public String getOperationType() { return operationType; }
    public String getAccountId() { return accountId; }
    public BigDecimal getAmount() { return amount; }
    public BigDecimal getBalanceBefore() { return balanceBefore; }
    public BigDecimal getBalanceAfter() { return balanceAfter; }
    public boolean isSuccess() { return success; }
    public String getDetail() { return detail; }
    public Instant getProcessedAt() { return processedAt; }
}