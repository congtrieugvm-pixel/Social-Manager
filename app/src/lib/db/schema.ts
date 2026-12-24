import { sqliteTable, integer, text } from "drizzle-orm/sqlite-core";
import { sql } from "drizzle-orm";
export * from "./browser-schema";

// Multi-tenant: every data row is scoped to an owning app_user. New users
// register → empty workspace; their inserts auto-set owner_user_id from
// the active session. Old rows backfilled to first admin in migration 0002.
export const groups = sqliteTable("groups", {
  browserProxyId: integer("browser_proxy_id"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  name: text("name").notNull(),
  color: text("color").notNull().default("#d94a1f"),
  description: text("description"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const statuses = sqliteTable("statuses", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  name: text("name").notNull(),
  color: text("color").notNull().default("#7a766a"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const countries = sqliteTable("countries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  name: text("name").notNull(),
  code: text("code"),
  color: text("color").notNull().default("#5e6ad2"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const machines = sqliteTable("machines", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  name: text("name").notNull(),
  color: text("color").notNull().default("#3f8fb0"),
  note: text("note"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const employees = sqliteTable("employees", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  name: text("name").notNull(),
  color: text("color").notNull().default("#b86a3f"),
  note: text("note"),
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const accounts = sqliteTable("accounts", {
  browserProxyId: integer("browser_proxy_id"),
  browserProxyMode: text("browser_proxy_mode").notNull().default("inherit"),
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  username: text("username").notNull(),

  groupId: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
  statusId: integer("status_id").references(() => statuses.id, { onDelete: "set null" }),
  countryId: integer("country_id").references(() => countries.id, { onDelete: "set null" }),
  machineId: integer("machine_id").references(() => machines.id, { onDelete: "set null" }),
  employeeId: integer("employee_id").references(() => employees.id, { onDelete: "set null" }),

  // Encrypted fields (AES-256-GCM). Format: `${ivBase64}:${ciphertextBase64}` (auth tag appended to ciphertext).
  encPassword: text("enc_password"),
  encEmail: text("enc_email"),
  enc2fa: text("enc_2fa"),
  encEmailPassword: text("enc_email_password"),

  // Manually stored recovery mailbox and mail credentials.
  encRecoveryEmail: text("enc_recovery_email"),
  encMailToken: text("enc_mail_token"),
  mailClientId: text("mail_client_id"),

  // JSON array of {enc:string, changedAt:number} — keep last 3 rotated credentials.
  passwordHistory: text("password_history"),
  emailPasswordHistory: text("email_password_history"),

  // Microsoft Graph OAuth2 tokens (encrypted). Bound to the Hotmail/Outlook mailbox authorized by user.
  encMsRefreshToken: text("enc_ms_refresh_token"),
  encMsAccessToken: text("enc_ms_access_token"),
  msTokenExpiresAt: integer("ms_token_expires_at"),
  msEmail: text("ms_email"),
  msClientId: text("ms_client_id"),
  msTokenVersion: integer("ms_token_version").notNull().default(0),
  msOAuthNonce: text("ms_oauth_nonce"),

  note: text("note"),

  avatarUrl: text("avatar_url"),
  // Cached avatar image as a data URL (TikTok CDN links expire after a few days), and when it
  // was cached (epoch s). A negative value = last refresh attempt failed at -value (backoff).
  avatarData: text("avatar_data"),
  avatarCachedAt: integer("avatar_cached_at"),
  followerCount: integer("follower_count"),
  followingCount: integer("following_count"),
  videoCount: integer("video_count"),

  // JSON array of last videos: [{ id, coverUrl, viewCount, likeCount, postedAt, caption }]
  lastVideos: text("last_videos"),

  lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
  lastSyncError: text("last_sync_error"),

  // Creator Rewards, read from TikTok Studio by the Windows program (lib/rewards.ts).
  rewardsStatus: text("rewards_status"),
  rewardsDetail: text("rewards_detail"),
  rewardsCheckedAt: integer("rewards_checked_at"),

  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const facebookAccounts = sqliteTable("facebook_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id"),
  username: text("username").notNull(),

  groupId: integer("group_id").references(() => groups.id, { onDelete: "set null" }),
  statusId: integer("status_id").references(() => statuses.id, { onDelete: "set null" }),
  countryId: integer("country_id").references(() => countries.id, { onDelete: "set null" }),
  machineId: integer("machine_id").references(() => machines.id, { onDelete: "set null" }),
  employeeId: integer("employee_id").references(() => employees.id, { onDelete: "set null" }),

  encPassword: text("enc_password"),
  encEmail: text("enc_email"),
  enc2fa: text("enc_2fa"),
  encEmailPassword: text("enc_email_password"),
  encAccessToken: text("enc_access_token"),
  tokenExpiresAt: integer("token_expires_at"),

  passwordHistory: text("password_history"),
  emailPasswordHistory: text("email_password_history"),

  fbUserId: text("fb_user_id"),
  fbName: text("fb_name"),
  fbProfilePic: text("fb_profile_pic"),

  note: text("note"),

  lastSyncedAt: integer("last_synced_at", { mode: "timestamp" }),
  lastSyncError: text("last_sync_error"),

  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const appUsers = sqliteTable("app_users", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  username: text("username").notNull().unique(),
  // scrypt-hashed password, format `salt$hash` (both base64).
  passwordHash: text("password_hash").notNull(),
  // 'admin' has full access including user mgmt; 'user' is everything else.
  role: text("role").notNull().default("user"),
  isActive: integer("is_active").notNull().default(1),
  // sha256 hex of the user's browser-extension API key (one per user; null = none). The key
  // itself is shown once on generation and never stored in plaintext.
  extKeyHash: text("ext_key_hash"),
  // sha256 hex of the user's MCP key (Claude controlling the web: /api/mcp). Separate from the
  // extension key, which can only save YouTube channels. Shown once, never stored in plaintext.
  mcpKeyHash: text("mcp_key_hash"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  updatedAt: integer("updated_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const appSessions = sqliteTable("app_sessions", {
  // 32-byte hex random token, also the cookie value.
  token: text("token").primaryKey(),
  userId: integer("user_id")
    .notNull()
    .references(() => appUsers.id, { onDelete: "cascade" }),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
  // unix seconds.
  expiresAt: integer("expires_at").notNull(),
});

// ---------------------------------------------------------------------------
// Insight (Page Reach) — independent of facebook_accounts. Pages themselves
// are never stored: they are listed live from Graph with these tokens.
// ---------------------------------------------------------------------------

export const insightTokens = sqliteTable("insight_tokens", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id").references(() => appUsers.id, { onDelete: "cascade" }),
  label: text("label"),
  // 'user' (lists /me/accounts) or 'page' (the token IS one page's token).
  kind: text("kind").notNull().default("user"),
  encToken: text("enc_token").notNull(),
  fbId: text("fb_id"), // user id or page id behind the token
  fbName: text("fb_name"),
  tokenPreview: text("token_preview"),
  lastError: text("last_error"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const insightPageGroups = sqliteTable("insight_page_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id").references(() => appUsers.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#5e6ad2"),
  parentId: integer("parent_id"), // null = top-level; two levels at most
  sortOrder: integer("sort_order").notNull().default(0),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

// One group per page (per owner). Composite PK (owner_user_id, page_id).
export const insightPageAssignments = sqliteTable("insight_page_assignments", {
  ownerUserId: integer("owner_user_id")
    .notNull()
    .references(() => appUsers.id, { onDelete: "cascade" }),
  pageId: text("page_id").notNull(),
  groupId: integer("group_id")
    .notNull()
    .references(() => insightPageGroups.id, { onDelete: "cascade" }),
});

// Last fetched Insight data per owner, so a page reload shows it instantly
// instead of re-reading every page from Graph. kind: 'reach' | 'pages' | 'posts'
// (key = page id) or 'pages' (key = "t:<tokenId>", the token's page list).
export const insightSnapshots = sqliteTable("insight_snapshots", {
  ownerUserId: integer("owner_user_id")
    .notNull()
    .references(() => appUsers.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  key: text("key").notNull(),
  data: text("data").notNull(), // JSON
  fetchedAt: integer("fetched_at").notNull(), // unix seconds
});

// ---------------------------------------------------------------------------
// Bookmark Key — YouTube channel bookmarks with "new video" badges.
// ---------------------------------------------------------------------------

export const ytGroups = sqliteTable("yt_groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id").references(() => appUsers.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#5e6ad2"),
  note: text("note"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const ytChannels = sqliteTable("yt_channels", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id").references(() => appUsers.id, { onDelete: "cascade" }),
  // Dedup key: UC… (YouTube), "tiktok:<user>", "url:<normalized link>"
  channelId: text("channel_id").notNull(),
  // youtube | tiktok | feed (RSS/Atom) | link (saved only, not tracked)
  kind: text("kind").notNull().default("youtube"),
  url: text("url"), // link to open (null = YouTube channel URL from id/handle)
  feedUrl: text("feed_url"), // RSS/Atom feed for kind "feed"
  title: text("title").notNull(),
  handle: text("handle"), // @name
  avatar: text("avatar"),
  groupId: integer("group_id").references(() => ytGroups.id, { onDelete: "set null" }),
  note: text("note"),
  // JSON: Array<{ id, title, published (ISO), url? }> — latest videos / posts.
  videos: text("videos"),
  lastSeenAt: integer("last_seen_at").notNull(), // unix s: videos after this are "new"
  checkedAt: integer("checked_at"), // unix s: last feed read
  checkError: text("check_error"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

// Insight "Comment tự động" (migration 0010)
export const fbCommentRules = sqliteTable("fb_comment_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id")
    .notNull()
    .references(() => appUsers.id, { onDelete: "cascade" }),
  targetType: text("target_type").notNull(), // page | group
  targetId: text("target_id").notNull(), // page id, or insight_page_groups.id
  comments: text("comments").notNull(), // JSON string[]
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  activeSince: integer("active_since").notNull(), // unix s
  backfillDays: integer("backfill_days").notNull().default(0), // also posts of N days before activeSince
  gapMinutes: integer("gap_minutes").notNull().default(0), // min minutes between 2 comments on one Page
  lastRunAt: integer("last_run_at"),
  createdAt: integer("created_at", { mode: "timestamp" })
    .notNull()
    .default(sql`(unixepoch())`),
});

export const fbCommentLog = sqliteTable("fb_comment_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id")
    .notNull()
    .references(() => appUsers.id, { onDelete: "cascade" }),
  ruleId: integer("rule_id").references(() => fbCommentRules.id, { onDelete: "set null" }),
  pageId: text("page_id").notNull(),
  postId: text("post_id").notNull(),
  postMessage: text("post_message"),
  comment: text("comment"),
  commentId: text("comment_id"),
  status: text("status").notNull(), // ok | error
  error: text("error"),
  createdAt: integer("created_at").notNull(), // unix s
});

export type InsightToken = typeof insightTokens.$inferSelect;
export type InsightPageGroup = typeof insightPageGroups.$inferSelect;

export type Account = typeof accounts.$inferSelect;
export type NewAccount = typeof accounts.$inferInsert;
export type FacebookAccount = typeof facebookAccounts.$inferSelect;
export type NewFacebookAccount = typeof facebookAccounts.$inferInsert;
export type Group = typeof groups.$inferSelect;
export type NewGroup = typeof groups.$inferInsert;
export type Status = typeof statuses.$inferSelect;
export type NewStatus = typeof statuses.$inferInsert;
export type Country = typeof countries.$inferSelect;
export type NewCountry = typeof countries.$inferInsert;
export type Machine = typeof machines.$inferSelect;
export type NewMachine = typeof machines.$inferInsert;
export type Employee = typeof employees.$inferSelect;
export type NewEmployee = typeof employees.$inferInsert;
export type AppUser = typeof appUsers.$inferSelect;
export type NewAppUser = typeof appUsers.$inferInsert;
export type AppSession = typeof appSessions.$inferSelect;
export type NewAppSession = typeof appSessions.$inferInsert;

// Uploaded images for "Đăng bài" (migration 0028): 48 h, public unguessable URL /api/media/<id>.
export const mediaFiles = sqliteTable("media_files", {
  id: text("id").primaryKey(),
  ownerUserId: integer("owner_user_id").notNull(),
  name: text("name"),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  chunks: integer("chunks").notNull(),
  createdAt: integer("created_at").notNull(), // unix s
  expiresAt: integer("expires_at").notNull(), // unix s
});
export const mediaChunks = sqliteTable("media_chunks", {
  fileId: text("file_id").notNull(),
  seq: integer("seq").notNull(),
  data: text("data").notNull(), // base64
});
export const mediaUploadLinks = sqliteTable("media_upload_links", {
  tokenHash: text("token_hash").primaryKey(),
  ownerUserId: integer("owner_user_id").notNull(),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});
// Uploaded videos (migrations 0033, 0034): the bytes are in R2 (social-manager-video Worker), public at /api/video/<id>.mp4.
export const mediaVideos = sqliteTable("media_videos", {
  id: text("id").primaryKey(),
  ownerUserId: integer("owner_user_id").notNull(),
  name: text("name"),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  status: text("status").notNull(), // uploading | ready
  createdAt: integer("created_at").notNull(), // unix s
  expiresAt: integer("expires_at").notNull(), // unix s
  uploadId: text("upload_id"), // R2 multipart upload; null = a video from before R2
});
// MCP keys (migration 0029): never expire, several per user; OAuth connections are rows too.
export const mcpKeys = sqliteTable("mcp_keys", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  ownerUserId: integer("owner_user_id").notNull(),
  keyHash: text("key_hash").notNull(),
  refreshHash: text("refresh_hash"),
  label: text("label").notNull(),
  clientId: text("client_id"),
  createdAt: integer("created_at").notNull(),
  lastUsedAt: integer("last_used_at"),
  revokedAt: integer("revoked_at"),
});
export const mcpOauthClients = sqliteTable("mcp_oauth_clients", {
  clientId: text("client_id").primaryKey(),
  name: text("name"),
  redirectUris: text("redirect_uris").notNull(),
  createdAt: integer("created_at").notNull(),
});
export const mcpOauthCodes = sqliteTable("mcp_oauth_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  ownerUserId: integer("owner_user_id").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  codeChallenge: text("code_challenge").notNull(),
  expiresAt: integer("expires_at").notNull(),
});