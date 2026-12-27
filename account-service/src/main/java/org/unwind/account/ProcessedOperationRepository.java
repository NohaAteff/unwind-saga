package org.unwind.account;

import org.springframework.data.jpa.repository.JpaRepository;
import java.util.List;

public interface ProcessedOperationRepository
        extends JpaRepository<ProcessedOperation, String> {

    List<ProcessedOperation> findBySagaIdOrderByProcessedAtAsc(String sagaId);
}