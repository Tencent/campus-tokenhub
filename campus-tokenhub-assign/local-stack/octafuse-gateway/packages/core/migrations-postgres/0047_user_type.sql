SET search_path TO octafuse_gateway;
ALTER TABLE users ADD COLUMN IF NOT EXISTS user_type VARCHAR(20) NOT NULL DEFAULT 'teacher' CHECK (user_type IN ('teacher','student'));
ALTER TABLE users ADD COLUMN IF NOT EXISTS user_type_source VARCHAR(20) NOT NULL DEFAULT 'default' CHECK (user_type_source IN ('default','manual','login','import'));
