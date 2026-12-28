package com.starling.auth.repository;

import com.starling.auth.model.db.AuditEventEntity;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.util.UUID;

@Repository
public interface AuditEventRepository extends JpaRepository<AuditEventEntity, UUID>,
        JpaSpecificationExecutor<AuditEventEntity> {

    /** Adds an event under the given ID. Does nothing if that ID is already stored. */
    @Transactional
    @Modifying
    @Query(value = """
            INSERT INTO iam.audit_event
                (event_id, occurred_at, event_type, actor_identity_id, actor_provider_id, actor_external_subject,
                 target_entity_type, outcome, ip_address, user_agent, details, metadata)
            VALUES
                (:eventId, :#{#e.occurredAt}, :#{#e.eventType}, :#{#e.actorIdentityId}, :#{#e.actorProviderId},
                 :#{#e.actorExternalSubject}, :#{#e.targetEntityType}, :#{#e.outcome}, CAST(:#{#e.ipAddress} AS inet),
                 :#{#e.userAgent}, :#{#e.details}, CAST(:metadataJson AS jsonb))
            ON CONFLICT (event_id) DO NOTHING
            """, nativeQuery = true)
    int insertOnce(@Param("eventId") UUID eventId, @Param("e") AuditEventEntity event,
                   @Param("metadataJson") String metadataJson);
}
