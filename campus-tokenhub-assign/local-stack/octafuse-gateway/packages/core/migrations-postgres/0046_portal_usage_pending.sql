-- 切换前停止旧版补算任务。旧行 NULL 按原水位处理；新行即使开始时间早于水位也要入账。
SET search_path TO octafuse_gateway;
ALTER TABLE api_key_request_logs ADD COLUMN IF NOT EXISTS portal_usage_pending boolean;
ALTER TABLE api_key_request_logs ALTER COLUMN portal_usage_pending SET DEFAULT true;
CREATE INDEX IF NOT EXISTS idx_request_logs_pending_usage
  ON api_key_request_logs(created_at) WHERE portal_usage_pending IS TRUE;
