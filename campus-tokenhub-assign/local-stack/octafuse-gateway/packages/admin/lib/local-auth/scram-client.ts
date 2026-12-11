/**
 * 浏览器端 SCRAM 入口。
 *
 * 实现全部在 `scram.ts`：只依赖 Web Crypto 与 btoa/atob，Node 与浏览器共用。
 * 单独保留这个文件，方便客户端组件按浏览器语义导入，也避免以后误引入 Node 专用 API。
 */

export {
	DEFAULT_SCRAM_ITERATIONS,
	MAX_SCRAM_ITERATIONS,
	MIN_SCRAM_ITERATIONS,
	SCRAM_KEY_BYTES,
	SCRAM_SALT_BYTES,
	ScramError,
	assertIterations,
	base64ToBytes,
	buildAuthMessage,
	buildClientFinalWithoutProof,
	buildServerFirst,
	bytesToBase64,
	computeClientProof,
	computeServerSignature,
	deriveVerifier,
	normalizePassword,
	parseClientFirst,
	randomNonce,
	verifyClientProof,
	type ScramClientFirst,
	type ScramVerifier,
} from './scram';
