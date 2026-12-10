export type Validator = ((value: unknown) => boolean) & {
	errors?: Array<{
		instancePath: string
		schemaPath: string
		keyword: string
		params: {
			additionalProperty?: string
			allowedValues?: unknown[]
			missingProperty?: string
			type?: string | string[]
		}
		propertyName?: string
		message?: string
	}> | null
}
export const actions: Validator
export const build: Validator
export const exploration: Validator
export const factoryCleanupReply: Validator
export const factoryDelivery: Validator
export const factoryPrepareReply: Validator
export const finding: Validator
export const gap: Validator
export const identifier: Validator
export const instance: Validator
export const journalCriterion: Validator
export const journalDefect: Validator
export const journalEntry: Validator
export const journalIssue: Validator
export const journalNote: Validator
export const journalObservation: Validator
export const journalQuestion: Validator
export const journalTopic: Validator
export const journalVerdict: Validator
export const plan: Validator
export const planCandidate: Validator
export const planDelta: Validator
export const planPatch: Validator
export const planRequest: Validator
export const profile: Validator
export const resource: Validator
export const response: Validator
export const result: Validator
export const revisionReference: Validator
export const services: Validator
export const testLevel: Validator
export const text: Validator
export const verification: Validator
export const work: Validator
export const workAssistantTurn: Validator
export const workAssistantTurnReply: Validator
export const workFactoryBuild: Validator
export const workFactoryCleanup: Validator
export const workFactoryFix: Validator
export const workFactoryPrepare: Validator
export const workQaExecute: Validator
export const workQaExplore: Validator
export const workQaFollow: Validator
export const workQaPlan: Validator
export const workQaRevise: Validator
export const workQaSetup: Validator
export const workerRule: Validator
