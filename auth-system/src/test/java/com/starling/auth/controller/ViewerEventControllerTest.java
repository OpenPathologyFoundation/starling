package com.starling.auth.controller;

import com.starling.auth.TestcontainersConfiguration;
import com.starling.auth.model.Identity;
import com.starling.auth.model.db.AuditEventEntity;
import com.starling.auth.model.db.IdentityEntity;
import com.starling.auth.repository.AuditEventRepository;
import com.starling.auth.repository.IdentityRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.authentication;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.csrf;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** Viewer audit events can arrive late and more than once (SYS-AUD-003). */
@SpringBootTest
@AutoConfigureMockMvc
@Import(TestcontainersConfiguration.class)
class ViewerEventControllerTest {

    private static final String WHEN = "2026-12-28T10:00:00.123Z";

    @Autowired private MockMvc mockMvc;
    @Autowired private AuditEventRepository auditEvents;
    @Autowired private IdentityRepository identities;

    private IdentityEntity user;

    @BeforeEach
    void setUp() {
        auditEvents.deleteAll();
        user = identities.findByProviderIdAndExternalSubject("test", "me").orElseGet(() -> identities.save(
                IdentityEntity.builder().providerId("test").externalSubject("me").displayName("Me").build()));
    }

    @Test
    void storesAnEventOnceUnderItsId() throws Exception {
        UUID id = UUID.randomUUID();
        send(user.getIdentityId(), event(id, "S1", "")).andExpect(status().isNoContent());
        send(user.getIdentityId(), event(id, "S1", ""), event(UUID.randomUUID(), "S2", ""))
                .andExpect(status().isNoContent());

        assertEquals(2, auditEvents.count());
        AuditEventEntity stored = auditEvents.findById(id).orElseThrow();
        assertEquals(Instant.parse(WHEN), stored.getOccurredAt().toInstant());
        assertEquals("VIEWER_SLIDE_VIEWED", stored.getEventType());
        assertEquals(user.getIdentityId(), stored.getActorIdentityId());
        assertEquals("me", stored.getActorExternalSubject());
        assertEquals("CASE", stored.getTargetEntityType());
        assertEquals("SUCCESS", stored.getOutcome());
        assertEquals("127.0.0.1", stored.getIpAddress());
        assertEquals("S1", stored.getMetadata().get("slideId"));
        assertNotNull(stored.getMetadata().get("receivedAt"));
    }

    @Test
    void doesNotChangeAStoredEvent() throws Exception {
        UUID id = UUID.randomUUID();
        send(user.getIdentityId(), event(id, "S1", ""));
        send(user.getIdentityId(), event(id, "S2", "")).andExpect(status().isNoContent());
        assertEquals("S1", auditEvents.findById(id).orElseThrow().getMetadata().get("slideId"));
    }

    @Test
    void refusesEventsOfAnotherUser() throws Exception {
        send(UUID.randomUUID(), event(UUID.randomUUID(), "S1", "")).andExpect(status().isConflict());
        assertEquals(0, auditEvents.count());
    }

    @Test
    void metadataFromTheViewerCannotReplaceTheCaseOrTheSource() throws Exception {
        UUID id = UUID.randomUUID();
        send(user.getIdentityId(), event(id, "S1", "\"slideCount\":3,\"caseId\":\"other\",\"source\":\"other\""));
        var metadata = auditEvents.findById(id).orElseThrow().getMetadata();
        assertEquals("C1", metadata.get("caseId"));
        assertEquals("viewer", metadata.get("source"));
        assertEquals(3, metadata.get("slideCount"));
    }

    @Test
    void stillAcceptsOlderClientsWithoutIds() throws Exception {
        send(null, event(null, "S1", "")).andExpect(status().isNoContent());
        assertEquals(1, auditEvents.count());
    }

    private static String event(UUID id, String slide, String metadata) {
        return """
                {%s"eventType":"VIEWER_SLIDE_VIEWED","caseId":"C1","accessionNumber":"C1","slideId":"%s",
                 "occurredAt":"%s","metadata":{%s}}
                """.formatted(id == null ? "" : "\"eventId\":\"" + id + "\",", slide, WHEN, metadata);
    }

    private ResultActions send(UUID userId, String... events) throws Exception {
        Identity me = Identity.builder().providerId("test").externalSubject("me").build();
        String body = "{" + (userId == null ? "" : "\"userId\":\"" + userId + "\",")
                + "\"events\":[" + String.join(",", events) + "]}";
        return mockMvc.perform(post("/api/viewer-events")
                .with(authentication(new UsernamePasswordAuthenticationToken(me, "N/A", List.of())))
                .with(csrf()).contentType(MediaType.APPLICATION_JSON).content(body));
    }
}
