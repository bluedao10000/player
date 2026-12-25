CREATE TABLE knowledge_channel_heads (
 market text NOT NULL CHECK (market IN ('cn','global')),
 work text NOT NULL,
 revision bigint NOT NULL CHECK (revision>0),
 digest text NOT NULL,
 PRIMARY KEY (market, work)
);
