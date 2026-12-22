SET search_path TO octafuse_gateway;
ALTER TABLE users ADD COLUMN IF NOT EXISTS visible_models TEXT;
