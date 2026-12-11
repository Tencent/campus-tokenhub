/*
 * Modified by the campus-tokenhub project (Tencent), 2026-12-10.
 * This file is part of a modified OctaFuse Gateway; see MODIFICATIONS.md.
 */

/**
 * 按模型每日赠送池的驱动分发层。
 *
 * 账本只在 Postgres 存在（`migrations-postgres/0041` + `0042`）：
 * - 非 Postgres 驱动读取返回空数组（等价「没有赠送」）；
 * - 写入抛 `ModelGrantUnsupportedError`，由管理端映射为 501，避免学生端看到 500。
 */
import type { StorageRef } from '../storage/critical-write-paths';
import { resolveDatabaseClient } from '../storage/critical-write-paths';
import type { ModelDailyGrant } from '../services/model-grant';
import {
	ModelGrantUnsupportedError,
	insertModelDailyGrant as insertPg,
	listActiveModelGrantsForUser as listForUserPg,
	type ModelDailyGrantInsert,
} from './postgres/model-grants.impl';

export { ModelGrantUnsupportedError };
export type { ModelDailyGrantInsert };

/** 该用户当前有效的全部赠送（每日 + 永久；非 PG 返回空）。 */
export async function listActiveModelGrantsForUser(
	storage: StorageRef,
	userId: string,
	at: Date
): Promise<ModelDailyGrant[]> {
	const client = resolveDatabaseClient(storage);
	if (client.driver !== 'postgres') return [];
	return listForUserPg(client, userId, at);
}

/** 幂等发放（非 PG 抛 `ModelGrantUnsupportedError`）。 */
export async function insertModelDailyGrant(
	storage: StorageRef,
	input: ModelDailyGrantInsert
): Promise<{ status: 'applied' | 'duplicate'; grant: ModelDailyGrant }> {
	const client = resolveDatabaseClient(storage);
	if (client.driver !== 'postgres') {
		throw new ModelGrantUnsupportedError();
	}
	return insertPg(client, input);
}
