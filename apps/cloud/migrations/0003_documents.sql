create table "documents" (
  "id" text not null primary key,
  "user_id" text not null references "user" ("id") on delete cascade,
  "title" text not null,
  "kind" text not null check ("kind" in ('file', 'folder')),
  "total_size_bytes" integer not null check ("total_size_bytes" >= 0 and "total_size_bytes" <= 8388608),
  "created_at" timestamptz not null default now()
);

create index "documents_user_id_created_at_idx" on "documents" ("user_id", "created_at" desc, "id" desc);

create table "document_files" (
  "document_id" text not null references "documents" ("id") on delete cascade,
  "relative_path" text not null,
  "content_type" text not null,
  "bytes" bytea not null,
  primary key ("document_id", "relative_path")
);
