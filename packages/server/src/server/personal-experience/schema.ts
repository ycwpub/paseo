import type { SchemaModule } from "../database/index.js";

export const personalExperienceSchema: SchemaModule = {
  name: "personal_experience",
  migrations: [
    {
      up(sql) {
        sql.exec(`
      CREATE TABLE experience_cards (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, mode TEXT NOT NULL CHECK(mode IN ('live','demo')), conversation_id TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX experience_cards_owner ON experience_cards(owner_id, mode, conversation_id);
      CREATE TABLE experience_reviews (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, mode TEXT NOT NULL, payload TEXT NOT NULL);
      CREATE INDEX experience_reviews_owner ON experience_reviews(owner_id, mode);
      CREATE TABLE experience_invites (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES experience_reviews(id), token_hash TEXT NOT NULL UNIQUE, password_salt TEXT, password_hash TEXT, payload TEXT NOT NULL);
      CREATE INDEX experience_invites_review ON experience_invites(review_id);
      CREATE TABLE experience_sessions (token_hash TEXT PRIMARY KEY, invite_id TEXT NOT NULL REFERENCES experience_invites(id), expires_at INTEGER NOT NULL);
      CREATE TABLE experience_comments (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES experience_reviews(id), invite_id TEXT NOT NULL REFERENCES experience_invites(id), client_id TEXT NOT NULL, request TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(invite_id, client_id));
      CREATE INDEX experience_comments_review ON experience_comments(review_id);
    `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE experience_submissions (id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES experience_cards(id), owner_id TEXT NOT NULL, mode TEXT NOT NULL, client_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(card_id, client_id));
          INSERT INTO experience_submissions SELECT json_extract(payload, '$.submission.id'), id, owner_id, mode, json_extract(payload, '$.submission.clientSubmitId'), json_extract(payload, '$.submission') FROM experience_cards WHERE json_extract(payload, '$.submission.id') IS NOT NULL;
          UPDATE experience_cards SET payload = json_set(payload, '$.revision', json_extract(payload, '$.revision') + 1) WHERE json_extract(payload, '$.submission.id') IS NOT NULL;
          CREATE TABLE experience_actions (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, submission_id TEXT NOT NULL REFERENCES experience_submissions(id), client_id TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(owner_id, client_id));
          CREATE INDEX experience_actions_owner ON experience_actions(owner_id);
        `);
      },
    },
    {
      breaking: true,
      up(sql) {
        sql.exec(`
          CREATE TABLE experience_shares (id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
          CREATE INDEX experience_shares_owner ON experience_shares(owner_id);
          ALTER TABLE experience_comments RENAME TO experience_comments_legacy;
          CREATE TABLE experience_comments (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES experience_reviews(id), invite_id TEXT REFERENCES experience_invites(id), actor_key TEXT NOT NULL, client_id TEXT NOT NULL, request TEXT NOT NULL, payload TEXT NOT NULL, UNIQUE(review_id, actor_key, client_id));
          INSERT INTO experience_comments SELECT id, review_id, invite_id, 'invite:' || invite_id, client_id, request, payload FROM experience_comments_legacy;
          DROP TABLE experience_comments_legacy;
          CREATE INDEX experience_comments_review ON experience_comments(review_id);
          CREATE TABLE experience_comment_events (id TEXT PRIMARY KEY, review_id TEXT NOT NULL REFERENCES experience_reviews(id), comment_id TEXT NOT NULL REFERENCES experience_comments(id), payload TEXT NOT NULL);
          CREATE INDEX experience_comment_events_review ON experience_comment_events(review_id);
        `);
      },
    },
    {
      up(sql) {
        sql.exec(`
          CREATE TABLE experience_share_sessions (token_hash TEXT PRIMARY KEY, share_id TEXT NOT NULL REFERENCES experience_shares(id), expires_at INTEGER NOT NULL);
        `);
      },
    },
  ],
};
