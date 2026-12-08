export type Actions = {
	oracle_command?: {
		argv: Array<string>
	}
	setup?: {
		url?: string
		entries?: Record<string, string>
		targetId?: string
		instanceId?: string
		operations?: Array<string>
		environment?: string
		build?: string
		correct?: boolean
		reset?: string
		data?: 'environment' | 'isolation' | 'factory'
		policy?: string
		policyFile?: string
		cleanup?: string
		hookTimeout?: number
		resetPerTest?: 'on' | 'off'
	}
	replace_instance?: {
		targetId: string
		instanceId: string
		instance: {
			entries: Record<string, string>
			environment?: string
			build?: string
			references?: Array<string>
			slots?: number
		}
	}
	list_targets?: Record<string, never>
	show_target?: {
		reference: string
		instance?: string
	}
	open_plan?: {
		target: string
		planId?: string
		request: {
			objective: string
			requirements?: Array<{
				id: string
				text: string
				source: string
				area?: string
				metadata?: Record<string, string | number | boolean>
			}>
			sourceContext?: Array<{
				uri: string
				content: string
			}>
			context?: {
				sources: Array<string>
				instructions?: string
			}
			tools?: Array<
				| string
				| {
						name: string
						kind: 'cli' | 'mcp' | 'skill'
						purpose: string
				  }
			>
			mode?: 'exploratory' | 'plan'
			build?: string
			title?: string
			references?: Array<string>
			subject?: string
		}
	}
	read_plan_request?: {
		planId: string
	}
	save_plan?: {
		planId: string
		candidate: {
			requirements?: Array<{
				id: string
				text: string
				source: string
				area?: string
				metadata?: Record<string, string | number | boolean>
			}>
			tests: Array<{
				id: string
				title: string
				requirementIds: Array<string>
				capability: string
				operations: Array<string>
				dependsOn: Array<string>
				assertions: Array<{
					id: string
					check: string
					checkKind: 'deterministic' | 'agent_observation'
					observe?: string
					expected?: string
					request?: string
					observeFrom?: string
				}>
				metadata?: Record<string, string | number | boolean>
				steps?: Array<{
					id: string
					body: string
					target?: string
					instance?: string
					accountRole?: {
						label: string
						kind?: string
					}
					assertions?: Array<{
						id: string
						check: string
						checkKind: 'deterministic' | 'agent_observation'
						observe?: string
						expected?: string
						request?: string
						observeFrom?: string
					}>
				}>
				body: string
			}>
			gaps: Array<{
				id: string
				severity: 'blocking' | 'non_blocking'
				status: 'open' | 'resolved' | 'deferred' | 'not_needed'
				requirementIds: Array<string>
				testIds: Array<string>
				question: string
				consequence: string
				decisionId: string | null
			}>
		}
	}
	edit_plan?: {
		reference: string
		rationale?: string
		patch?: {
			requirements?: Record<
				string,
				{
					text?: string
					source?: string
					area?: string
					metadata?: Record<string, string | number | boolean>
				} | null
			>
			tests?: Record<
				string,
				{
					title?: string
					requirementIds?: Array<string>
					capability?: string
					operations?: Array<string>
					dependsOn?: Array<string>
					assertions?: Record<
						string,
						{
							check?: string
							checkKind?: 'deterministic' | 'agent_observation'
							observe?: string | null
							expected?: string | null
							request?: string | null
							observeFrom?: string | null
						} | null
					>
					assertionsOrder?: Array<string>
					metadata?: Record<string, string | number | boolean>
					steps?: Record<
						string,
						{
							body?: string
							target?: string | null
							instance?: string | null
							accountRole?: {
								label: string
								kind?: string
							} | null
							assertions?: Record<
								string,
								{
									check?: string
									checkKind?: 'deterministic' | 'agent_observation'
									observe?: string | null
									expected?: string | null
									request?: string | null
									observeFrom?: string | null
								} | null
							> | null
							assertionsOrder?: Array<string>
						} | null
					>
					body?: string
					stepsOrder?: Array<string>
				} | null
			>
			gaps?: Record<
				string,
				{
					severity?: 'blocking' | 'non_blocking'
					requirementIds?: Array<string>
					testIds?: Array<string>
					question?: string
					consequence?: string
				} | null
			>
			target?: string
			request?: {
				objective?: string
				title?: string | null
				references?: Array<string>
				context?: {
					sources: Array<string>
					instructions?: string
				} | null
				sourceContext?: Array<{
					uri: string
					content: string
				}>
				tools?: Array<
					| string
					| {
							name: string
							kind: 'cli' | 'mcp' | 'skill'
							purpose: string
					  }
				>
				mode?: 'exploratory' | 'plan'
				build?: string | null
				subject?: string | null
			}
			requirementsOrder?: Array<string>
			testsOrder?: Array<string>
			gapsOrder?: Array<string>
		}
		candidate?: {
			requirements?: Array<{
				id: string
				text: string
				source: string
				area?: string
				metadata?: Record<string, string | number | boolean>
			}>
			tests: Array<{
				id: string
				title: string
				requirementIds: Array<string>
				capability: string
				operations: Array<string>
				dependsOn: Array<string>
				assertions: Array<{
					id: string
					check: string
					checkKind: 'deterministic' | 'agent_observation'
					observe?: string
					expected?: string
					request?: string
					observeFrom?: string
				}>
				metadata?: Record<string, string | number | boolean>
				steps?: Array<{
					id: string
					body: string
					target?: string
					instance?: string
					accountRole?: {
						label: string
						kind?: string
					}
					assertions?: Array<{
						id: string
						check: string
						checkKind: 'deterministic' | 'agent_observation'
						observe?: string
						expected?: string
						request?: string
						observeFrom?: string
					}>
				}>
				body: string
			}>
			gaps: Array<{
				id: string
				severity: 'blocking' | 'non_blocking'
				status: 'open' | 'resolved' | 'deferred' | 'not_needed'
				requirementIds: Array<string>
				testIds: Array<string>
				question: string
				consequence: string
				decisionId: string | null
			}>
		}
		expectSha256?: string
	}
	read_pending?: {
		planId: string
	}
	revise_plan?: {
		planId: string
		delta: {
			requirements?: Record<
				string,
				{
					remove?: boolean
					text?: string
					source?: string
					area?: string
				}
			>
			tests: Record<
				string,
				{
					remove?: boolean
					title?: string
					requirementIds?: Array<string>
					capability?: string
					operations?: Array<string>
					dependsOn?: Array<string>
					assertions?: Array<{
						check: string
						checkKind: 'deterministic' | 'agent_observation'
						observe?: string
						expected?: string
						request?: string
						observeFrom?: string
					}>
					steps?: Array<{
						id: string
						body: string
						target?: string
						instance?: string
						accountRole?: {
							label: string
							kind?: string
						}
						assertions?: Array<{
							id: string
							check: string
							checkKind: 'deterministic' | 'agent_observation'
							observe?: string
							expected?: string
							request?: string
							observeFrom?: string
						}>
					}>
					body?: string
				}
			>
			gaps?: Record<
				string,
				{
					question: string
					consequence: string
					testIds: Array<string>
				}
			>
		}
		expectSha256?: string
	}
	answer_gap?: {
		planId: string
		gapId: string
		kind: 'clarify' | 'accept_assumption' | 'defer'
		value: string
		source?: string
		rationale: string
		expectSha256?: string
	}
	start_test?: {
		planId: string
		build?: string
		mode?: 'auto' | 'exploratory' | 'regression'
		level?: 'smoke' | 'normal' | 'deep'
		explorers?: number
		minutes?: number
		instance?: string
		timeoutSeconds?: number
		objective?: string
		target?: string
		sources?: Array<string>
		instructions?: string
		since?: string
		until?: string
		scope?: Array<string>
		url?: string
		entries?: Record<string, string>
		reset?: string
		data?: 'environment' | 'isolation' | 'factory'
		policy?: string
		policyFile?: string
		cleanup?: string
		hookTimeout?: number
		repo?: string
	}
	test_status?: {
		explorationId: string
		report?: boolean
		waitSeconds?: number
	}
	begin_run?: {
		runId: string
		reference: string
		build: string
		instance?: string
		tests?: Array<string>
		partial?: 'ready_only' | 'wait_for_resolution'
		onNewBlocker?: 'continue_independent' | 'return_to_oracle'
		timeoutSeconds?: number
		retestOf?: string
	}
	read_run?: {
		runId: string
		tests?: Array<string>
		gate?: boolean
		includePlan?: boolean
	}
	record_check?: {
		runId: string
		testId: string
		assertionId: string
		result?: 'passed' | 'failed' | 'inconclusive' | 'not_checked'
		observed?: string
		absent?: boolean
		request?: string
		reason?: string
		evidence?: Array<
			| {
					text: string
					kind?: string
			  }
			| {
					file: string
					kind?: string
			  }
		>
	}
	close_test?: {
		runId: string
		testId: string
		stepId?: string
		outcome?: 'blocked' | 'not_run' | 'error'
		cause?: 'deadline'
		reason?: string
		evidence?: Array<
			| {
					text: string
					kind?: string
			  }
			| {
					file: string
					kind?: string
			  }
		>
	}
	record_finding?: {
		runId: string
		finding: {
			id: string
			type: 'defect' | 'potential_issue'
			severity: 'low' | 'medium' | 'high' | 'critical'
			assertionIds: Array<string>
			requirementIds: Array<string>
			title: string
			expected: string
			observed: string
			reproduction: Array<string>
			evidenceIds: Array<string>
			metadata?: Record<string, string | number | boolean>
		}
	}
	record_gap?: {
		runId: string
		gap: {
			id: string
			severity: 'blocking' | 'non_blocking'
			status: 'open' | 'resolved' | 'deferred' | 'not_needed'
			requirementIds: Array<string>
			testIds: Array<string>
			question: string
			consequence: string
			decisionId: string | null
		}
	}
	finish_run?: {
		runId: string
		completion: 'completed' | 'interrupted' | 'operational_error'
		cause?: 'deadline' | 'host_stopped' | 'tool_unavailable'
		reason?: string
		cleanup: 'completed' | 'failed' | 'not_applicable'
		cleanupReason: string
	}
	status?: {
		planId: string
	}
	inbox?: Record<string, never>
	next_tester_steps?: {
		explorationId: string
	}
	tester_steps_started?: {
		explorationId: string
		names: Array<string>
	}
	tester_step_done?: {
		explorationId: string
		name: string
		step: 'study' | 'test' | 'record' | 'follow' | 'rules' | 'merge' | 'verify'
		activity?: string
		failure?: 'agent_unavailable' | 'agent_interrupted' | 'host_error'
		failureDetail?: string
		agentId?: string
	}
	follow_test?: {
		explorationId: string
		timeoutSeconds?: number
	}
	pause_test?: {
		explorationId: string
		reason: string
	}
	resume_run?: {
		runId: string
		error?: Array<string>
		reason?: string
	}
	request_work?: {
		type: 'qa.setup' | 'qa.plan' | 'qa.revise' | 'qa.execute'
		subject: string
		build?: string
		instance?: string
		workId?: string
		waitSeconds?: number
	}
	list_work?: {
		open?: boolean
		service?: 'qa' | 'factory' | 'oracle' | 'assistant'
		subject?: string
	}
	show_work?: {
		workId: string
	}
	next_work?: {
		service?: 'qa' | 'factory' | 'oracle' | 'assistant'
		types?: Array<string>
	}
	claim_work?: {
		workId: string
		consumer: string
		kind?: 'builtin' | 'external' | 'human' | 'session'
		claimSeconds?: number
	}
	report_work?: {
		token: string
		seq: number
		items?: Array<
			| {
					kind: 'step'
					step: string
					who?: string
					status: 'started' | 'completed' | 'failed' | 'skipped'
			  }
			| {
					kind: 'activity'
					who?: string
					text: string
			  }
			| {
					kind: 'usage'
					observedModels?: Array<string>
					costUsd?: number
					costPartial?: boolean
					modelFallback?: string
			  }
			| {
					kind: 'process'
					pid: number
					born: string
			  }
		>
	}
	finish_work?: {
		token: string
		reply?: unknown
	}
	fail_work?: {
		token: string
		cause: 'agent_unavailable' | 'tool_unavailable' | 'resource_unavailable' | 'refused' | 'deadline'
		reasons: Array<string>
	}
	cancel_work?: {
		workId: string
		reason: string
	}
	lease_resource?: {
		token: string
	}
	release_resource?: {
		token: string
	}
	list_leases?: Record<string, never>
	edit_target?: {
		targetId: string
		profile: Record<string, unknown>
		expectSha256?: string
	}
	edit_instance?: {
		targetId: string
		instanceId: string
		instance: Record<string, unknown>
	}
	edit_resource?: {
		targetId: string
		instanceId: string
		kind: string
		resourceId: string
		resource: Record<string, unknown>
	}
	archive_record?: {
		kind: 'target' | 'plan' | 'instance'
		id: string
		targetId?: string
		archived: boolean
	}
	delete_record?: {
		kind: 'target' | 'plan' | 'instance'
		id: string
		targetId?: string
		confirm?: string
	}
}

export type Build = string

export type Exploration = {
	planId: string
	build: string
	mode?: 'exploratory' | 'regression'
	level?: 'smoke' | 'normal' | 'deep'
	explorers?: number
	minutes?: number
	instance?: string
	timeoutSeconds?: number
	since?: string
	until?: string
	repo?: string
}

export type FactoryCleanupReply = {
	status: 'completed'
}

export type FactoryDelivery = {
	build: string
	instanceId: string
	instance?: {
		entries: Record<string, string>
		environment?: string
		build?: string
		references?: Array<string>
		slots?: number
	}
}

export type FactoryPrepareReply = {
	status: 'completed' | 'failed'
	facts?: string
	reason?: string
}

export type Finding = {
	id: string
	type: 'defect' | 'potential_issue'
	severity: 'low' | 'medium' | 'high' | 'critical'
	assertionIds: Array<string>
	requirementIds: Array<string>
	title: string
	expected: string
	observed: string
	reproduction: Array<string>
	evidenceIds: Array<string>
	metadata?: Record<string, string | number | boolean>
}

export type Gap = {
	id: string
	severity: 'blocking' | 'non_blocking'
	status: 'open' | 'resolved' | 'deferred' | 'not_needed'
	requirementIds: Array<string>
	testIds: Array<string>
	question: string
	consequence: string
	decisionId: string | null
}

export type Identifier = string

export type Instance = {
	entries: Record<string, string>
	environment?: string
	build?: string
	references?: Array<string>
	slots?: number
}

export type JournalCriterion = {
	kind: 'criterion'
	id?: string
	supersedes?: string
	rule?: string
	text: string
	source?: string
	verdict?: 'ok' | 'wrong'
	saw?: string
	area?: string
	ruleSha256?: string
}

export type JournalDefect = {
	kind: 'defect'
	id?: string
	supersedes?: string
	rule?: string
	title: string
	expected: string
	actual: string
	severity: 'critical' | 'high' | 'medium' | 'low'
	about?: string
	steps?: string | Array<string>
	saw?: string
	value?: string
	via?: 'ui' | 'api' | 'code' | 'other'
	evidence?: string | Array<string>
	links?: Array<string>
	suspected?: boolean
	question?: string
}

export type JournalEntry = {
	kind: 'criterion' | 'observation' | 'defect' | 'question' | 'verdict' | 'note' | 'issue' | 'topic'
	id?: string
	supersedes?: string
}

export type JournalIssue = {
	kind: 'issue'
	id?: string
	supersedes?: string
	title: string
	severity: 'critical' | 'high' | 'medium' | 'low'
	reports: Array<string>
	note?: string
}

export type JournalNote = {
	kind: 'note'
	id?: string
	supersedes?: string
	text: string
	about?: string
	area?: string
	evidence?: string | Array<string>
}

export type JournalObservation = {
	kind: 'observation'
	id?: string
	supersedes?: string
	about?: string
	steps?: string | Array<string>
	saw: string
	value?: string
	repeats?: string
	verdict?: 'ok' | 'wrong'
	via?: 'ui' | 'api' | 'code' | 'other'
	evidence?: string | Array<string>
	confirms?: string
	refutes?: string
}

export type JournalQuestion = {
	kind: 'question'
	id?: string
	supersedes?: string
	rule?: string
	question: string
	actual?: string
	about?: string
	blocking?: boolean
}

export type JournalTopic = {
	kind: 'topic'
	id?: string
	supersedes?: string
	question: string
	label?: string
	members: Array<string>
}

export type JournalVerdict = {
	kind: 'verdict'
	id?: string
	supersedes?: string
	defect: string
	result: 'fixed' | 'not_fixed' | 'not_retested'
	saw?: string
	evidence?: string | Array<string>
}

export type PlanCandidate = {
	requirements?: Array<{
		id: string
		text: string
		source: string
		area?: string
		metadata?: Record<string, string | number | boolean>
	}>
	tests: Array<{
		id: string
		title: string
		requirementIds: Array<string>
		capability: string
		operations: Array<string>
		dependsOn: Array<string>
		assertions: Array<{
			id: string
			check: string
			checkKind: 'deterministic' | 'agent_observation'
			observe?: string
			expected?: string
			request?: string
			observeFrom?: string
		}>
		metadata?: Record<string, string | number | boolean>
		steps?: Array<{
			id: string
			body: string
			target?: string
			instance?: string
			accountRole?: {
				label: string
				kind?: string
			}
			assertions?: Array<{
				id: string
				check: string
				checkKind: 'deterministic' | 'agent_observation'
				observe?: string
				expected?: string
				request?: string
				observeFrom?: string
			}>
		}>
		body: string
	}>
	gaps: Array<{
		id: string
		severity: 'blocking' | 'non_blocking'
		status: 'open' | 'resolved' | 'deferred' | 'not_needed'
		requirementIds: Array<string>
		testIds: Array<string>
		question: string
		consequence: string
		decisionId: string | null
	}>
}

export type PlanDelta = {
	requirements?: Record<
		string,
		{
			remove?: boolean
			text?: string
			source?: string
			area?: string
		}
	>
	tests: Record<
		string,
		{
			remove?: boolean
			title?: string
			requirementIds?: Array<string>
			capability?: string
			operations?: Array<string>
			dependsOn?: Array<string>
			assertions?: Array<{
				check: string
				checkKind: 'deterministic' | 'agent_observation'
				observe?: string
				expected?: string
				request?: string
				observeFrom?: string
			}>
			steps?: Array<{
				id: string
				body: string
				target?: string
				instance?: string
				accountRole?: {
					label: string
					kind?: string
				}
				assertions?: Array<{
					id: string
					check: string
					checkKind: 'deterministic' | 'agent_observation'
					observe?: string
					expected?: string
					request?: string
					observeFrom?: string
				}>
			}>
			body?: string
		}
	>
	gaps?: Record<
		string,
		{
			question: string
			consequence: string
			testIds: Array<string>
		}
	>
}

export type PlanPatch = {
	requirements?: Record<
		string,
		{
			text?: string
			source?: string
			area?: string
			metadata?: Record<string, string | number | boolean>
		} | null
	>
	tests?: Record<
		string,
		{
			title?: string
			requirementIds?: Array<string>
			capability?: string
			operations?: Array<string>
			dependsOn?: Array<string>
			assertions?: Record<
				string,
				{
					check?: string
					checkKind?: 'deterministic' | 'agent_observation'
					observe?: string | null
					expected?: string | null
					request?: string | null
					observeFrom?: string | null
				} | null
			>
			assertionsOrder?: Array<string>
			metadata?: Record<string, string | number | boolean>
			steps?: Record<
				string,
				{
					body?: string
					target?: string | null
					instance?: string | null
					accountRole?: {
						label: string
						kind?: string
					} | null
					assertions?: Record<
						string,
						{
							check?: string
							checkKind?: 'deterministic' | 'agent_observation'
							observe?: string | null
							expected?: string | null
							request?: string | null
							observeFrom?: string | null
						} | null
					> | null
					assertionsOrder?: Array<string>
				} | null
			>
			body?: string
			stepsOrder?: Array<string>
		} | null
	>
	gaps?: Record<
		string,
		{
			severity?: 'blocking' | 'non_blocking'
			requirementIds?: Array<string>
			testIds?: Array<string>
			question?: string
			consequence?: string
		} | null
	>
	target?: string
	request?: {
		objective?: string
		title?: string | null
		references?: Array<string>
		context?: {
			sources: Array<string>
			instructions?: string
		} | null
		sourceContext?: Array<{
			uri: string
			content: string
		}>
		tools?: Array<
			| string
			| {
					name: string
					kind: 'cli' | 'mcp' | 'skill'
					purpose: string
			  }
		>
		mode?: 'exploratory' | 'plan'
		build?: string | null
		subject?: string | null
	}
	requirementsOrder?: Array<string>
	testsOrder?: Array<string>
	gapsOrder?: Array<string>
}

export type PlanRequest = {
	objective: string
	requirements?: Array<{
		id: string
		text: string
		source: string
		area?: string
		metadata?: Record<string, string | number | boolean>
	}>
	sourceContext?: Array<{
		uri: string
		content: string
	}>
	context?: {
		sources: Array<string>
		instructions?: string
	}
	tools?: Array<
		| string
		| {
				name: string
				kind: 'cli' | 'mcp' | 'skill'
				purpose: string
		  }
	>
	mode?: 'exploratory' | 'plan'
	build?: string
	title?: string
	references?: Array<string>
	subject?: string
}

export type Plan = {
	contractVersion: 'toolkit-2'
	planId: string
	revision: number
	previousRevision: number | null
	target: {
		targetId: string
		revision: number
		sha256: string
	}
	objective: string
	requirements: Array<{
		id: string
		text: string
		source: string
		area?: string
		metadata?: Record<string, string | number | boolean>
	}>
	tests: Array<{
		id: string
		title: string
		requirementIds: Array<string>
		capability: string
		operations: Array<string>
		readiness: 'ready' | 'blocked' | 'deferred'
		gapIds: Array<string>
		dependsOn: Array<string>
		assertions: Array<{
			id: string
			check: string
			checkKind: 'deterministic' | 'agent_observation'
			observe?: string
			expected?: string
			request?: string
			observeFrom?: string
		}>
		metadata?: Record<string, string | number | boolean>
		steps?: Array<{
			id: string
			body: string
			target?: string
			instance?: string
			accountRole?: {
				label: string
				kind?: string
			}
			assertions?: Array<{
				id: string
				check: string
				checkKind: 'deterministic' | 'agent_observation'
				observe?: string
				expected?: string
				request?: string
				observeFrom?: string
			}>
		}>
		body: string
	}>
	gaps: Array<{
		id: string
		severity: 'blocking' | 'non_blocking'
		status: 'open' | 'resolved' | 'deferred' | 'not_needed'
		requirementIds: Array<string>
		testIds: Array<string>
		question: string
		consequence: string
		decisionId: string | null
	}>
	assumptions: Array<{
		decisionId: string
		text: string
	}>
	decisions: Array<{
		id: string
		gapId: string
		kind: 'clarify' | 'accept_assumption' | 'defer'
		actor: string
		rationale: string
		value: string
		source: string | null
	}>
	removals?: Array<{
		revision: number
		actor: string
		rationale: string
		testIds: Array<string>
		closedGaps: Array<{
			gapId: string
			reason: string
		}>
	}>
	coverage: Array<{
		requirementId: string
		testIds: Array<string>
		status: 'planned' | 'blocked' | 'deferred'
	}>
	title?: string
	references?: Array<string>
	subject?: string
	context?: {
		sources: Array<string>
		instructions?: string
	}
	build?: string
	mode?: 'exploratory' | 'plan'
}

export type Profile = {
	contractVersion: 'toolkit-2'
	targetId: string
	revision: number
	entryPoints: Array<{
		name: string
		kind: 'url' | 'command' | 'value'
		purpose: string
	}>
	capabilities: Array<string>
	tools: Array<{
		name: string
		kind: 'cli' | 'mcp' | 'skill'
		purpose: string
		version?: string
		executable?: string
		reachable: boolean
	}>
	authentication: {
		kind: 'none' | 'environment' | 'browser_session'
		references: Array<string>
	}
	allowedOperations: Array<string>
	startup: {
		owner: 'factory' | 'checkmate'
		command: Array<string> | null
		waitForBuild?: boolean
	}
	cleanup: string
	reset?: {
		owner: 'checkmate' | 'environment' | 'isolation' | 'factory'
		command: Array<string> | null
		cleanup?: Array<string> | null
		policy?:
			| {
					text: string
			  }
			| {
					path: string
			  }
			| null
		timeoutSeconds?: number
		perTest?: boolean
	}
	readyForLiveExecution: boolean
	explore?: {
		level?: 'smoke' | 'normal' | 'deep'
		explorers?: number
	}
	approvals?: {
		plan: 'required' | 'none'
		result: 'required' | 'none'
	}
	leases?: Record<
		string,
		{
			per: 'work' | 'tester'
			required: boolean
			maxSeconds?: number
		}
	>
}

export type Resource = {
	references?: Array<string>
	facts?: string
}

export type Response = {
	status: 'completed' | 'needs_decision' | 'interrupted' | 'operational_error' | 'rejected'
	subject: string
	reasons: Array<string>
}

export type Result = {
	contractVersion: 'toolkit-2'
	runId: string
	plan: {
		planId: string
		revision: number
		sha256: string
	}
	target: {
		targetId: string
		revision: number
		sha256: string
	}
	instanceId: string
	applicationBuild: string
	selectedTestIds: Array<string>
	retestOf: string | null
	startedAt: string
	finishedAt: string
	attempts: number
	completion: 'completed' | 'completed_with_errors' | 'interrupted' | 'operational_error'
	completionCause?: 'deadline' | 'host_stopped' | 'tool_unavailable' | null
	completionReason?: string | null
	tests: Array<{
		testId: string
		outcome: 'passed' | 'failed' | 'inconclusive' | 'blocked' | 'not_run' | 'error'
		cause?: 'deadline'
		reason: string | null
		assertions: Array<{
			assertionId: string
			check: string
			checkKind: 'deterministic' | 'agent_observation'
			stepId?: string
			result: 'passed' | 'failed' | 'inconclusive' | 'not_checked'
			observed: string | null
			reason: string | null
			evidenceIds: Array<string>
		}>
		steps?: Array<{
			stepId: string
			outcome: 'passed' | 'failed' | 'inconclusive' | 'blocked' | 'not_run' | 'error'
			reason: string | null
			environment: {
				targetId: string
				targetRevision: number
				targetSha256: string
				instanceId: string
				build: string
			}
		}>
	}>
	findings: Array<{
		id: string
		type: 'defect' | 'potential_issue'
		severity: 'low' | 'medium' | 'high' | 'critical'
		requirementIds: Array<string>
		title: string
		expected: string
		observed: string
		reproduction: Array<string>
		evidenceIds: Array<string>
		testIds: Array<string>
		assertionIds: Array<string>
		metadata?: Record<string, string | number | boolean>
	}>
	newGaps: Array<{
		id: string
		severity: 'blocking' | 'non_blocking'
		status: 'open' | 'resolved' | 'deferred' | 'not_needed'
		requirementIds: Array<string>
		testIds: Array<string>
		question: string
		consequence: string
		decisionId: string | null
	}>
	evidence: Array<{
		id: string
		testId: string
		assertionId: string | null
		kind: string
		name: string
		mediaType: string
		sha256: string
		size: number
		stepId?: string
		environment?: {
			targetId: string
			targetRevision: number
			targetSha256: string
			instanceId: string
			build: string
		}
	}>
	cleanup: {
		status: 'completed' | 'failed' | 'not_applicable'
		reason: string
	}
	coverage: {
		status: 'complete' | 'partial' | 'not_executed'
		requirements: Array<{
			requirementId: string
			status: 'tested' | 'deferred' | 'uncovered'
			testIds: Array<string>
			reason: string | null
		}>
	}
}

export type RevisionReference = string

export type Services = {
	qa: {
		consumer: 'builtin' | 'external' | 'human'
		harness?: 'claude' | 'pi'
		name?: string
		confirmed?: 'ai-oracle'
		claimSeconds?: number
		sessionSeconds?: number
	}
	factory: {
		consumer: 'builtin' | 'external' | 'human'
		harness?: 'claude' | 'pi'
		name?: string
		confirmed?: 'ai-oracle'
		claimSeconds?: number
		sessionSeconds?: number
	}
	oracle: {
		consumer: 'builtin' | 'external' | 'human'
		harness?: 'claude' | 'pi'
		name?: string
		confirmed?: 'ai-oracle'
		claimSeconds?: number
		sessionSeconds?: number
	}
	types: Record<
		string,
		{
			consumer: 'builtin' | 'external' | 'human'
			harness?: 'claude' | 'pi'
			name?: string
			confirmed?: 'ai-oracle'
		}
	>
	next: {
		reviseAfterAnswer: boolean
		fixAfterAcceptedClaim: boolean
		retestAfterBuild: boolean
		planAfterBuild: boolean
		exploreAgain: {
			on: boolean
			maxExplorations: number
		}
	}
}

export type TestLevel = 'smoke' | 'normal' | 'deep'

export type Text = string

export type Verification = {
	id: string
	seen: boolean
	saw: string
}

export type WorkAssistantTurnReply = {
	answer: string
	denials?: Array<string>
}

export type WorkAssistantTurn = {
	requestId: string
	chatId: string
	harness: 'claude' | 'pi'
	model: string | null
	provider: string | null
	effort: string | null
	modelId: string | null
}

export type WorkFactoryBuild = {
	planId: string
	targetId: string
	build: string | null
	source: string | null
}

export type WorkFactoryCleanup = {
	targetId: string
	instanceId: string
	marker: string
	leaseId: string
}

export type WorkFactoryFix = {
	planId: string
	targetId: string
	claimIds: Array<string>
	runIds: Array<string>
}

export type WorkFactoryPrepare = {
	targetId: string
	instanceId: string
	marker: string
	leaseId: string
	resources: Array<{
		kind: string
		resourceId: string
	}>
}

export type WorkQaExecute = {
	runId: string
	attempt: number
	launch?: {
		harness: 'claude' | 'pi'
		allow: Array<string>
		claudeArgs: Array<string>
		timeoutSeconds?: number
		nativeTools: boolean
	}
}

export type WorkQaExplore = {
	explorationId: string
	build: string
	instance: string
	level: 'smoke' | 'normal' | 'deep'
	testers: number
}

export type WorkQaFollow = {
	explorationId: string
	answers: Array<string>
}

export type WorkQaPlan = {
	planId: string
	build: string
	instance: string
	targetId: string
	targetRevision: number
	entries: Record<string, string>
	planning: {
		objective: string
		requirements?: Array<{
			id: string
			text: string
			source: string
			area?: string
			metadata?: Record<string, string | number | boolean>
		}>
		sourceContext?: Array<{
			uri: string
			content: string
		}>
		context?: {
			sources: Array<string>
			instructions?: string
		}
		tools?: Array<
			| string
			| {
					name: string
					kind: 'cli' | 'mcp' | 'skill'
					purpose: string
			  }
		>
		mode?: 'exploratory' | 'plan'
		build?: string
		title?: string
		references?: Array<string>
		subject?: string
	}
	launch?: {
		harness: 'claude' | 'pi'
		allow: Array<string>
		claudeArgs: Array<string>
		timeoutSeconds?: number
		nativeTools: boolean
	}
}

export type WorkQaRevise = {
	planId: string
	launch?: {
		harness: 'claude' | 'pi'
		allow: Array<string>
		claudeArgs: Array<string>
		timeoutSeconds?: number
		nativeTools: boolean
	}
}

export type WorkQaSetup = {
	targetId: string
	launch?: {
		harness: 'claude' | 'pi'
		allow: Array<string>
		claudeArgs: Array<string>
		timeoutSeconds?: number
		nativeTools: boolean
	}
}

export type Work = {
	workId: string
	type: string
	subject: string
	input: unknown
	cause: string | null
	dedupeKey: string | null
	requestedBy: string
	requestedAt: string
	deadlineSeconds: number | null
	attempts: number
}

export type WorkerRule = {
	text: string
	source: string
	area: string
}
