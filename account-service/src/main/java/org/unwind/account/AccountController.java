package org.unwind.account;

import org.springframework.web.bind.annotation.*;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;

@RestController
@RequestMapping("/accounts")
@CrossOrigin(origins = {
        "http://localhost:5173",
        "http://127.0.0.1:5173",
        "http://localhost:5174",
        "http://localhost:5175"
})
public class AccountController {

    private final AccountRepository accountRepository;
    private final ProcessedOperationRepository operationRepository;

    public AccountController(
            AccountRepository accountRepository,
            ProcessedOperationRepository operationRepository) {
        this.accountRepository = accountRepository;
        this.operationRepository = operationRepository;
    }

    @GetMapping
    public List<AccountBalance> getAccounts() {
        return accountRepository.findAll().stream()
                .sorted((a, b) -> a.getId().compareTo(b.getId()))
                .map(a -> new AccountBalance(a.getId(), a.getBalance()))
                .toList();
    }

    @GetMapping("/operations")
    public List<OperationView> getOperations(@RequestParam String sagaId) {
        return operationRepository
                .findBySagaIdOrderByProcessedAtAsc(sagaId)
                .stream()
                .map(op -> new OperationView(
                        op.getSagaId(),
                        op.getOperationType(),
                        op.getAccountId(),
                        op.getAmount(),
                        op.getBalanceBefore(),
                        op.getBalanceAfter(),
                        op.isSuccess(),
                        op.getDetail(),
                        op.getProcessedAt()))
                .toList();
    }

    public record AccountBalance(String id, BigDecimal balance) {}

    public record OperationView(
            String sagaId,
            String operationType,
            String accountId,
            BigDecimal amount,
            BigDecimal balanceBefore,
            BigDecimal balanceAfter,
            boolean success,
            String detail,
            Instant processedAt) {}
}