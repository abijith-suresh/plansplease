alter table "session" add column "signedInWithGitHub" boolean not null default false;

create table "cli_credentials" (
  "token_hash" bytea not null primary key check (octet_length("token_hash") = 32),
  "user_id" text not null references "user" ("id") on delete cascade
);

create index "cli_credentials_user_id_idx" on "cli_credentials" ("user_id");
