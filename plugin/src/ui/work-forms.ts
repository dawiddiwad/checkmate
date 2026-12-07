import type { Store } from '../store.ts'
import type { WorkBody } from '../work.ts'
import type { WorkFactoryBuild, WorkFactoryCleanup, WorkFactoryFix, WorkFactoryPrepare, WorkQaPlan } from '../types.ts'
import { cleanupStatuses } from '../runs.ts'
import { targetRequest } from '../targets.ts'

type FormReply = { reply: unknown } | { error: string }
export type WorkField = { name: string; label: string; help: string; choices?: readonly string[]; oneLine?: boolean }
// A form with reply builds its own reply from the values, and gives an error text for a value that it cannot use.
export type WorkForm = {
	steps: (work: WorkBody, store: Store) => string[]
	fields: WorkField[]
	reply?: (values: Record<string, string>) => FormReply
}

const noEntryReason = {
	name: 'reason',
	label: 'Reason for no journal entry',
	help: 'Fill this in only when the exploration recorded no entry.',
}

const inShell = 'in a shell that has the claim token'

function entryStep(store: Store, targetId: string) {
	const entries = targetRequest(store, targetId).entryPoints.map((entry) => `${entry.name} (${entry.kind})`)
	return `Start the build on an instance. For a new instance, give one name=value line in Entries for each entry point of ${targetId}: ${entries.join(', ')}.`
}

const instanceSteps = [
	'Give a new build. Checkmate refuses a build that an instance of the target serves or served.',
	'In Instance ID, give a new ID, or the ID of an active instance to redeploy. Leave Entries empty for a redeploy.',
	'Checkmate refuses a redeploy while a test uses the instance.',
]

const deliveryFields: WorkField[] = [
	{ name: 'build', label: 'Build', help: 'The build that the instance serves.', oneLine: true },
	{
		name: 'instanceId',
		label: 'Instance ID',
		help: 'A new ID, for example b7box, or the ID of an active instance to redeploy.',
		oneLine: true,
	},
	{
		name: 'entries',
		label: 'Entries (new instance only)',
		help: 'One name=value line for each entry point of the target. Leave empty to redeploy.',
	},
	{
		name: 'environment',
		label: 'Environment (optional)',
		help: 'Say where a new instance runs, for example staging.',
		oneLine: true,
	},
]

function entriesOf(text: string): { entries: Record<string, string> } | { error: string } {
	const entries: Record<string, string> = {}
	for (const line of text.split('\n').map((each) => each.trim())) {
		if (!line) continue
		const at = line.indexOf('=')
		if (at < 1) return { error: `Entries: write each entry as name=value on its own line, not ${line}.` }
		const name = line.slice(0, at).trim()
		if (Object.hasOwn(entries, name)) return { error: `Entries: give entry point ${name} once.` }
		entries[name] = line.slice(at + 1).trim()
	}
	return { entries }
}

function deliveryReply(values: Record<string, string>): FormReply {
	const value = (name: string) => values[name]?.trim() ?? ''
	if (!value('build')) return { error: 'Write the build.' }
	if (!value('instanceId')) return { error: 'Write the instance ID.' }
	const reply = { build: value('build'), instanceId: value('instanceId') }
	if (!value('entries')) return { reply }
	const parsed = entriesOf(value('entries'))
	if ('error' in parsed) return parsed
	return {
		reply: {
			...reply,
			instance: {
				entries: parsed.entries,
				...(value('environment') ? { environment: value('environment') } : {}),
			},
		},
	}
}

function statusField(help: string): WorkField {
	return { name: 'status', label: 'Status', help, choices: ['completed', 'failed'] }
}

function statusReply(values: Record<string, string>): FormReply {
	const status = values.status?.trim() ?? ''
	const reason = values.reason?.trim() ?? ''
	if (status !== 'completed' && status !== 'failed') return { error: 'Choose the status: completed or failed.' }
	return {
		reply: {
			status,
			...(status === 'completed' ? { facts: values.facts?.trim() ?? '' } : {}),
			...(reason ? { reason } : {}),
		},
	}
}

function leasedWords(resources: WorkFactoryPrepare['resources']) {
	if (!resources.length) return 'The grant leases no other resource.'
	return `The grant also leases: ${resources.map((item) => `${item.kind} ${item.resourceId}`).join(', ')}.`
}

export const workForms: Record<string, WorkForm> = {
	'qa.explore': {
		steps: () => [
			'Test the build of this work on its instance.',
			'Record each thing you find with checkmate explore log in a shell that has the claim token.',
			'The plan needs rules before you finish. Add them in the rules of the plan page. A plan with no revision has no rule editor: give the reason for no rules, and the next built-in test derives them.',
		],
		fields: [
			noEntryReason,
			{
				name: 'rulesReason',
				label: 'Reason for no rules',
				help: 'Fill this in only when the plan has no rules and you cannot add them.',
			},
		],
	},
	'qa.follow': {
		steps: () => [
			'Test the oracle answers of this work.',
			'Record each thing you find with checkmate explore log in a shell that has the claim token.',
			'One entry is sufficient for the work. The check does not need one entry for each answer.',
		],
		fields: [noEntryReason],
	},
	'qa.setup': {
		steps: (work) => [
			`Check the tools and the access of target ${work.subject}.`,
			`Run checkmate target save ${work.subject} ${inShell}.`,
			'Finish after the save. A save that Checkmate rejected does not count.',
		],
		fields: [],
	},
	'qa.plan': {
		steps: (work) => {
			const { build, instance } = work.input as WorkQaPlan
			return [
				`Write the plan ${work.subject} for build ${build} on instance ${instance}.`,
				'Give each requirement a test or an open gap.',
				`Run checkmate plan save ${work.subject} ${inShell}.`,
				`If the build contradicts a value that a source states, record the defect now. Run checkmate explore open ${work.subject} --build ${build} --instance ${instance}.`,
				'Then record the claim with checkmate explore log <explorationId>.',
				'Finish after the save.',
			]
		},
		fields: [],
	},
	'qa.revise': {
		steps: (work) => [
			`Apply the recorded answers to plan ${work.subject}.`,
			`Run checkmate plan revise ${work.subject} ${inShell}.`,
			'Finish when no decision is pending and no check needs a migration.',
		],
		fields: [],
	},
	'qa.execute': {
		steps: (work) => [
			'Do the action of each test on the instance of the run.',
			'Record a check for each assertion.',
			`A failed check needs a defect finding before the finish. Record it with checkmate run finding ${work.subject} ${inShell}.`,
			'Close each test. A test with no checks closes as error, blocked, or not run, with a reason.',
			'Give the cleanup of the tool session. Then finish. The finish also finishes the run.',
		],
		fields: [
			{
				name: 'cleanup',
				label: 'Cleanup',
				help: 'The state of the tool session after the run. Empty means not applicable. A failed cleanup finishes the run as an operational error.',
				choices: cleanupStatuses,
			},
			{
				name: 'cleanupReason',
				label: 'Cleanup reason',
				help: 'Say what you closed or why no cleanup was necessary.',
			},
		],
	},
	'factory.build': {
		steps: (work, store) => {
			const { planId, targetId, build, source } = work.input as WorkFactoryBuild
			return [
				build
					? `Build ${build} for plan ${planId} of target ${targetId}. Deliver this build and no other.`
					: `Build plan ${planId} of target ${targetId}. The plan names no build. Give the build that you deliver.`,
				...(source ? [`Build from ${source}.`] : []),
				entryStep(store, targetId),
				...instanceSteps,
				'Finish. Checkmate records the build on the instance.',
			]
		},
		fields: deliveryFields,
		reply: deliveryReply,
	},
	'factory.fix': {
		steps: (work, store) => {
			const { planId, targetId, claimIds, runIds } = work.input as WorkFactoryFix
			return [
				`Fix the open defects of plan ${planId} of target ${targetId}.`,
				...(claimIds.length
					? [`Fix the claims ${claimIds.join(', ')}. Read them with checkmate claim list ${planId}.`]
					: []),
				...(runIds.length
					? [`Fix the defects of the runs ${runIds.join(', ')}. Read each with checkmate run show <runId>.`]
					: []),
				`Deliver a build that plan ${planId} has not tested.`,
				entryStep(store, targetId),
				...instanceSteps,
				'Finish. Checkmate records the build on the instance. Then QA retests on it.',
			]
		},
		fields: deliveryFields,
		reply: deliveryReply,
	},
	'factory.prepare': {
		steps: (work) => {
			const { targetId, instanceId, marker, resources } = work.input as WorkFactoryPrepare
			return [
				`Prepare the test data of ${marker} on instance ${targetId}/${instanceId}.`,
				leasedWords(resources),
				'Choose completed, and give the facts that the replicants need, for example the user names.',
				'If you cannot prepare the data, choose failed and give the reason. Checkmate refuses the lease.',
			]
		},
		fields: [
			statusField('Completed grants the lease. Failed refuses it.'),
			{
				name: 'facts',
				label: 'Facts for the replicants',
				help: 'Empty means no facts. At most 8192 characters.',
			},
			{ name: 'reason', label: 'Reason', help: 'Necessary for failed.' },
		],
		reply: statusReply,
	},
	'factory.cleanup': {
		steps: (work) => {
			const { targetId, instanceId, marker } = work.input as WorkFactoryCleanup
			return [
				`Clean the test data of ${marker} on instance ${targetId}/${instanceId}.`,
				'The resources of the grant stay held until the data is clean.',
				'Finish when the data is clean. The finish frees the resources.',
				'If you cannot clean the data, use Fail. The resources stay held, and Checkmate requests the cleanup again.',
			]
		},
		fields: [],
		reply: () => ({ reply: { status: 'completed' } }),
	},
}

export const replyField = {
	name: 'reply',
	label: 'Reply as JSON',
	help: 'Leave this empty when the check asks for no reply.',
}

export function workFormOf(type: string) {
	return Object.hasOwn(workForms, type) ? workForms[type] : null
}

export function formReply(form: WorkForm, values: Record<string, string>): FormReply {
	if (form.reply) return form.reply(values)
	const filled = form.fields
		.map((field) => [field, values[field.name]?.trim() ?? ''] as const)
		.filter(([, value]) => value)
	const wrong = filled.find(([field, value]) => field.choices && !field.choices.includes(value))
	if (wrong) return { error: `${wrong[0].label} must be one of: ${wrong[0].choices!.join(', ')}.` }
	return { reply: filled.length ? Object.fromEntries(filled.map(([field, value]) => [field.name, value])) : null }
}

export function jsonReply(text: string): FormReply {
	if (!text.trim()) return { reply: null }
	try {
		return { reply: JSON.parse(text) }
	} catch {
		return { error: 'The reply is not valid JSON. Correct it, or leave the field empty.' }
	}
}
