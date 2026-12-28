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
import java.util.Set;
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
        send(user.getIdentityId(), event(id, "C1", "")).andExpect(status().isNoContent());
        send(user.getIdentityId(), event(id, "C1", ""), event(UUID.randomUUID(), "C2", ""))
                .andExpect(status().isNoContent());

        assertEquals(2, auditEvents.count());
        AuditEventEntity stored = auditEvents.findById(id).orElseThrow();
        assertEquals(Instant.parse(WHEN), stored.getOccurredAt().toInstant());
        assertEquals("VIEWER_CASE_OPENED", stored.getEventType());
        assertEquals(user.getIdentityId(), stored.getActorIdentityId());
        assertEquals("me", stored.getActorExternalSubject());
        assertEquals("CASE", stored.getTargetEntityType());
        assertEquals("SUCCESS", stored.getOutcome());
        assertEquals("127.0.0.1", stored.getIpAddress());
        assertEquals("C1", stored.getMetadata().get("caseId"));
        assertNotNull(stored.getMetadata().get("receivedAt"));
    }

    @Test
    void doesNotChangeAStoredEvent() throws Exception {
        UUID id = UUID.randomUUID();
        send(user.getIdentityId(), event(id, "C1", ""));
        send(user.getIdentityId(), event(id, "C2", "")).andExpect(status().isNoContent());
        assertEquals("C1", auditEvents.findById(id).orElseThrow().getMetadata().get("caseId"));
    }

    @Test
    void refusesEventsOfAnotherUser() throws Exception {
        send(UUID.randomUUID(), event(UUID.randomUUID(), "C1", "")).andExpect(status().isConflict());
        assertEquals(0, auditEvents.count());
    }

    @Test
    void metadataFromTheViewerCannotReplaceTheCaseOrTheSource() throws Exception {
        UUID id = UUID.randomUUID();
        send(user.getIdentityId(), event(id, "C1", "\"slideCount\":3,\"caseId\":\"other\",\"source\":\"other\""));
        var metadata = auditEvents.findById(id).orElseThrow().getMetadata();
        assertEquals("C1", metadata.get("caseId"));
        assertEquals("viewer", metadata.get("source"));
        assertEquals(3, metadata.get("slideCount"));
    }

    /** SYS-AUD-004. The answer confirms the batch, or an older viewer would send the slide again and again. */
    @Test
    void storesNothingAboutSlides() throws Exception {
        UUID opened = UUID.randomUUID();
        send(user.getIdentityId(),
                event(UUID.randomUUID(), "C1", "").replace("VIEWER_CASE_OPENED", "VIEWER_SLIDE_VIEWED"),
                event(opened, "C1", "\"slideCount\":3,\"slideId\":\"S1\",\"viewport\":\"1,2\"")
                        .replace("\"caseId\"", "\"slideId\":\"S1\",\"caseId\""))
                .andExpect(status().isNoContent());

        assertEquals(1, auditEvents.count());
        assertEquals(Set.of("slideCount", "caseId", "accessionNumber", "source", "receivedAt"),
                auditEvents.findById(opened).orElseThrow().getMetadata().keySet());
    }

    @Test
    void stillAcceptsOlderClientsWithoutIds() throws Exception {
        send(null, event(null, "C1", "")).andExpect(status().isNoContent());
        assertEquals(1, auditEvents.count());
    }

    private static String event(UUID id, String caseId, String metadata) {
        return """
                {%s"eventType":"VIEWER_CASE_OPENED","caseId":"%s","accessionNumber":"C1",
                 "occurredAt":"%s","metadata":{%s}}
                """.formatted(id == null ? "" : "\"eventId\":\"" + id + "\",", caseId, WHEN, metadata);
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
