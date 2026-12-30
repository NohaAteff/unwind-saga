export interface SagaView {
    id: string;
    fromAccount: string;
    toAccount: string;
    amount: number;
    state: string;
    failStep: string;
    detail: string;
    updatedAt: string;
}

export interface ExecutionEvent {
    sagaId: string;
    eventType: string;
    source: string;
    target: string;
    queue: string;
    step: string;
    status: string;
    detail: string;
    accountId: string | null;
    fromAccount: string | null;
    toAccount: string | null;
    amount: number | null;
    balanceBefore: number | null;
    balanceAfter: number | null;
    timestamp: string;
}