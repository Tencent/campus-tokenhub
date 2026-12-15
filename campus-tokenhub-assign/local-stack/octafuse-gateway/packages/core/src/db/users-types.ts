/** 共享类型：`UsersRepository` 与多引擎实现共用。 */
export type UserMaxBudgetFilter = 'positive' | 'zero_or_negative' | 'null';

export interface InsertUserParams {
	id: string;
	email: string;
	/** 姓名；开户时由上游身份提供，缺省为 NULL（不再写进 email）。 */
	name?: string | null;
	budgetMax?: number | null;
	budgetBase?: number | null;
	budgetSpent?: number | null;
	budgetPeriod?: string;
	budgetResetAt?: string | null;
	walletGranted?: number | null;
	walletSpent?: number | null;
	status?: string;
	metadata?: string | null;
	chargedCostFactors?: string | null;
	externalSystem?: string | null;
	externalUserId?: string | null;
	userType?: 'student' | 'teacher';
	userTypeSource?: 'default' | 'manual' | 'login' | 'import';
}
