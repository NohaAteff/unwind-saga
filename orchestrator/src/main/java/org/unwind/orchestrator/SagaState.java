// package org.unwind.orchestrator;

// public enum SagaState {
//     STARTED,
//     DEBITED,
//     CREDITED,
//     COMPLETED,
//     COMPENSATING,
//     FAILED
// }
package org.unwind.orchestrator;

public enum SagaState {
    STARTED,
    DEBITED,
    CREDITED,
    COMPLETED,

    REVERSING_CREDIT,
    REFUNDING_DEBIT,

    COMPENSATED,
    FAILED,
    COMPENSATION_FAILED
}