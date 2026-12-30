package org.unwind.common.event;

import java.math.BigDecimal;

public record ExecutionEvent(
    String sagaId,
    String eventType,
    String source,
    String target,
    String queue,
    String step,
    String status,
    String detail,
    String accountId,
    String fromAccount,
    String toAccount,
    BigDecimal amount,
    BigDecimal balanceBefore,
    BigDecimal balanceAfter,
    String timestamp
) {}