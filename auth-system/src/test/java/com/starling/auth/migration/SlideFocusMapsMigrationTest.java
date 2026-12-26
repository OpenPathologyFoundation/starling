package com.starling.auth.migration;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.HexFormat;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** Runs every migration on an empty database, then checks what the focus map tables accept (V14). */
@Testcontainers
class SlideFocusMapsMigrationTest {

    private static final String SLIDE_SHA = "ab".repeat(32);

    @Container
    private static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer("postgres:16-alpine");

    @BeforeAll
    static void migrate() throws Exception {
        Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration").load().migrate();
        try (Connection c = connect()) {
            run(c, Files.readString(Path.of("db-roles/focus_map_importer.sql")));
            run(c, Files.readString(Path.of("db-roles/focus_map_importer.sql"))); // can be run again
            for (String schema : new String[] {"wsi", "wsi_edu"}) {
                String collection = schema.equals("wsi") ? "clinical" : "educational";
                run(c, """
                        WITH c AS (INSERT INTO %1$s.cases (case_id, collection) VALUES ('C1', '%2$s') RETURNING id),
                             p AS (INSERT INTO %1$s.parts (case_id, part_label) SELECT id, 'A' FROM c RETURNING id),
                             b AS (INSERT INTO %1$s.blocks (part_id, block_label) SELECT id, '1' FROM p RETURNING id)
                        INSERT INTO %1$s.slides (block_id, slide_id, relative_path, format)
                        SELECT id, s, s || '.svs', 'svs' FROM b, unnest(ARRAY['S1', 'S2']) s
                        """.formatted(schema, collection));
            }
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"wsi", "wsi_edu"})
    void keepsTheExactTextAndRefusesTheSameMapTwice(String schema) throws Exception {
        String map = map(1024, SLIDE_SHA, " \n");
        try (Connection c = connect()) {
            c.setAutoCommit(false);
            insert(c, schema, "S1", map, sha(map), SLIDE_SHA, 1024);
            assertEquals(map, text(c, "SELECT map::text FROM " + schema + ".slide_focus_maps"));
            assertState("23505", () -> insert(c, schema, "S1", map, sha(map), SLIDE_SHA, 1024));
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"wsi", "wsi_edu"})
    void refusesAMapThatDisagreesWithItsRow(String schema) throws Exception {
        String map = map(1024, SLIDE_SHA, "");
        String noChecksum = map.replace("\"sha256\":\"" + SLIDE_SHA + "\",", "");
        try (Connection c = connect()) {
            assertState("23514", () -> insert(c, schema, "S1", map, "cd".repeat(32), SLIDE_SHA, 1024));
            assertState("23514", () -> insert(c, schema, "S1", map, sha(map), "cd".repeat(32), 1024));
            assertState("23514", () -> insert(c, schema, "S1", map, sha(map), SLIDE_SHA, 512));
            assertState("23514", () -> insert(c, schema, "S1", noChecksum, sha(noChecksum), SLIDE_SHA, 1024));
        }
    }

    @ParameterizedTest
    @ValueSource(strings = {"wsi", "wsi_edu"})
    void isNeverChangedAndGoesWithItsSlide(String schema) throws Exception {
        String map = map(1024, SLIDE_SHA, "");
        try (Connection c = connect()) {
            insert(c, schema, "S2", map, sha(map), SLIDE_SHA, 1024);
            assertState("23001", () -> run(c, "UPDATE " + schema + ".slide_focus_maps SET imported_by = 'x'"));
            run(c, "DELETE FROM " + schema + ".slides WHERE slide_id = 'S2'");
            assertEquals("0", text(c, "SELECT count(*) FROM " + schema + ".slide_focus_maps"));
        }
    }

    @Test
    void theImportRoleCanOnlyFindSlidesAndAddMaps() throws Exception {
        String map = map(2048, SLIDE_SHA, "");
        try (Connection c = connect()) {
            c.setAutoCommit(false);
            run(c, "SET ROLE focus_map_importer");
            insert(c, "wsi", "S1", map, sha(map), SLIDE_SHA, 2048);
            for (String sql : new String[] {
                "DELETE FROM wsi.slide_focus_maps", "UPDATE wsi.slide_focus_maps SET step_px = 1",
                "SELECT * FROM wsi.cases", "SELECT * FROM core.patients", "SELECT hmac FROM wsi.slides",
                "UPDATE wsi.slides SET relative_path = 'x'", "DELETE FROM wsi_edu.slides"}) {
                assertState("42501", () -> run(c, sql));
            }
            assertEquals("f", text(c, "SELECT rolsuper FROM pg_roles WHERE rolname = 'focus_map_importer'"));
        }
    }

    private static String map(int step, String slideSha, String end) {
        return "{ \"format\":\"strixqc-focusmap\",\"version\":1,\"slide\":{\"sha256\":\"" + slideSha
                + "\",\"file_bytes\":1234},\"method\":{\"strixqc\":\"0.1.0\",\"fingerprint\":\"4b908ac77949\"},"
                + "\"grid\":{\"step_px\":" + step + "}}" + end;
    }

    private static void insert(Connection c, String schema, String slide, String map, String mapSha,
                               String slideSha, int step) throws SQLException {
        try (var st = c.prepareStatement("INSERT INTO " + schema + ".slide_focus_maps (slide_id, slide_sha256, "
                + "slide_file_bytes, map_sha256, format_version, strixqc_version, method_fingerprint, step_px, map) "
                + "SELECT id, ?, 1234, ?, 1, '0.1.0', '4b908ac77949', ?, ?::json FROM " + schema
                + ".slides WHERE slide_id = ?")) {
            st.setString(1, slideSha);
            st.setString(2, mapSha);
            st.setInt(3, step);
            st.setString(4, map);
            st.setString(5, slide);
            assertEquals(1, st.executeUpdate());
        }
    }

    private interface Sql {
        void run() throws Exception;
    }

    /** Runs a statement that must fail, and leaves the transaction around it usable. */
    private static void assertState(String state, Sql sql) {
        SQLException e = assertThrows(SQLException.class, sql::run);
        assertEquals(state, e.getSQLState(), e.getMessage());
    }

    private static Connection connect() throws SQLException {
        // autosave: a refused statement does not end the transaction
        String url = POSTGRES.getJdbcUrl();
        return DriverManager.getConnection(url + (url.contains("?") ? "&" : "?") + "autosave=always",
                POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    private static void run(Connection c, String sql) throws SQLException {
        try (var st = c.createStatement()) {
            st.execute(sql);
        }
    }

    private static String text(Connection c, String sql) throws SQLException {
        try (var st = c.createStatement(); ResultSet rs = st.executeQuery(sql)) {
            assertTrue(rs.next());
            return rs.getString(1);
        }
    }

    private static String sha(String s) throws Exception {
        return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
    }
}
