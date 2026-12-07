import type { InvalidRecipe, ReachCheck, Recipe, RecipeCatalog, RecipeEntry } from '../../recipes.ts'
import { listRecipes, projectRecipeFolder, recipeProblem, toolExecutable } from '../../recipes.ts'
import type { Html } from '../html.ts'
import type { Page } from '../layout.ts'
import { notice } from '../components/notice.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { fold } from '../components/fold.ts'
import { listPageRow } from '../components/list-row.ts'
import { button } from '../components/button.ts'
import { frame } from '../components/frame.ts'
import { wordMark } from '../components/status-mark.ts'
import { jumpLinks } from '../components/tabs.ts'
import { html, join } from '../html.ts'
import { settingsPage } from './settings.ts'

const agentOnly = '\n> **Agent only:** This file contains repository or workflow instructions for coding agents.\n\n'

function readCatalog(workspace: string): RecipeCatalog & { error: string | null } {
	try {
		return { ...listRecipes(workspace), error: null }
	} catch (error) {
		return { recipes: [], invalid: [], error: (error as Error).message }
	}
}

function fileName(path: string) {
	return path.split(/[\\/]/).at(-1)!
}

function invalidHref(item: InvalidRecipe) {
	return `/settings/invalid-recipes?file=${encodeURIComponent(fileName(item.path))}`
}

function invalidPill() {
	return wordMark({ state: 'invalid', label: 'Invalid', attrs: { 'data-source': 'invalid' } })
}

const sourceLabel = { 'built-in': 'Built-in', custom: 'Custom' }

function sourcePill(source: RecipeEntry['source']) {
	return html`<span class="e84-recipe__badge" data-source="${source}">${sourceLabel[source]}</span>`
}

function codes(items: string[]) {
	return items.length
		? join(
				items.map((item) => html`<code>${item}</code>`),
				' '
			)
		: html`<span class="e84-muted">none</span>`
}

function commandText(args: string[]) {
	return args.map((arg) => (/[\s"'\\]/.test(arg) ? JSON.stringify(arg) : arg)).join(' ')
}

function kindText(recipe: Recipe) {
	return recipe.kind === 'mcp' ? 'MCP server' : 'command-line tool'
}

function detection(recipe: Recipe) {
	return recipe.detect === 'runtime'
		? html`The Node.js that runs Checkmate`
		: html`<code>${toolExecutable(recipe)}</code> on <code>PATH</code>`
}

const recipesLede = html`Tool descriptions for Checkmate. The target sets what replicants may do. Built-in recipes come
	with Checkmate. Custom recipes come from <code>.checkmate/recipes/</code> in this workspace.`

function recipeList(workspace: string, catalog: ReturnType<typeof readCatalog>, open: string | null) {
	const { recipes, invalid, error } = catalog
	const rows = recipes.map(({ source, recipe }) =>
		listPageRow({
			key: `recipe:${recipe.name}`,
			href: `/settings/recipes/${recipe.name}`,
			top: recipe.name,
			tags: sourcePill(source),
			lines: [recipe.purpose, html`${recipe.capability} · ${kindText(recipe)} · ${detection(recipe)}`],
			open: recipe.name === open,
		})
	)
	const invalidRows = invalid.map((item) =>
		listPageRow({
			key: `invalid:${fileName(item.path)}`,
			href: invalidHref(item),
			top: item.name,
			tags: invalidPill(),
			lines: [
				'Checkmate does not use this recipe.',
				html`<span class="e84-fail e84-lower">${recipeProblem(item)}</span>`,
			],
		})
	)
	const custom = recipes.some((entry) => entry.source === 'custom') || invalid.length
	const count = rows.length + invalidRows.length
	return html`<div class="e84-split__list e84-stack" data-region="recipes">
		${error ? notice({ kind: 'fail', content: html`Checkmate cannot read the recipes. ${error}` }) : ''}
		${
			count
				? frame({
						title: html`Recipes <b>${count}</b>`,
						body: html`<ul class="e84-recipes" aria-label="Recipes">
							${rows} ${invalidRows}
						</ul>`,
					})
				: ''
		}
		${
			custom || error
				? ''
				: emptyNotice({
						what: 'No custom recipe yet.',
						next: html`Drop a recipe JSON file in <code>${projectRecipeFolder(workspace)}</code>.`,
					})
		}
	</div>`
}

function recipesLayout(workspace: string, catalog: ReturnType<typeof readCatalog>, entry: RecipeEntry | undefined) {
	return html`<p class="e84-lede">${recipesLede}</p>
		<div class="e84-split e84-split--recipes">
			${recipeList(workspace, catalog, entry?.recipe.name ?? null)} ${entry ? recipeDetail(entry) : ''}
		</div>`
}

export function recipesPage(workspace: string): Page {
	const catalog = readCatalog(workspace)
	return settingsPage(
		'/settings/recipes',
		'Recipes',
		['recipes'],
		recipesLayout(workspace, catalog, catalog.recipes[0])
	)
}

function entryPoints(recipe: Recipe) {
	if (!recipe.entryPoints?.length) return html`<p class="e84-note">No entry point. The recipe fits every target.</p>`
	return html`<p class="e84-muted">Entry points ${recipe.entryPoints.length}</p>
		<ul class="e84-requires">
			${recipe.entryPoints.map(
				(entry) =>
					html`<li class="e84-lower">
						<code>${entry.name}</code> ·
						${entry.kind}${entry.pattern ? html` · format <code>${entry.pattern}</code>` : ''}
						<span class="e84-muted">${entry.purpose}</span>
					</li>`
			)}
		</ul>`
}

function checkText(check: ReachCheck) {
	if (check.check === 'http')
		return html`HTTP request to the <code>${check.entry}</code> entry. It answers below HTTP 500.`
	return html`Command <code>${commandText(check.run)}</code> exits with code
		0${check.contains?.length ? html`, and its output contains ${codes(check.contains)}` : ''}.`
}

function reachability(recipe: Recipe) {
	if (!recipe.reachable?.length)
		return html`<p class="e84-muted">
			Setup reachability checks:
			<span class="e84-lower">no check. Setup leaves the instance of the target not checked.</span>
		</p>`
	return html`<p class="e84-muted">Setup reachability checks</p>
		<ul class="e84-requires">
			${recipe.reachable.map((check) => html`<li class="e84-lower">${checkText(check)}</li>`)}
		</ul>`
}

function fact(label: string, value: Html | string) {
	return html`<dt>${label}</dt>
		<dd class="e84-lower">${value}</dd>`
}

function pairs(values: Record<string, string>) {
	const entries = Object.entries(values)
	return entries.length
		? html`<span class="e84-chips"
				>${entries.map(([key, value]) => html`<code class="e84-chip">${key}=${value}</code>`)}</span
			>`
		: html`<span class="e84-muted">none</span>`
}

function recipeFacts({ source, path, recipe }: RecipeEntry) {
	const server = recipe.server
	return html`<dl class="e84-facts">
		${fact('Source', sourcePill(source))} ${source === 'custom' ? fact('File', html`<code>${path}</code>`) : ''}
		${fact('Tool for', html`<code>${recipe.capability}</code> · ${kindText(recipe)}`)}
		${fact('Detection', detection(recipe))}
		${server ? fact('Server', html`<code>${commandText([server.command, ...server.args])}</code> in <code>${server.cwd}</code>`) : ''}
	</dl>`
}

function testingFacts(recipe: Recipe) {
	const observe = Object.entries(recipe.observeFrom).map(([value, reading]) => `${value} (${reading})`)
	return html`<dl class="e84-facts">
		${fact('Observes from', codes(observe))} ${fact('Evidence', codes(recipe.evidence))}
		${recipe.evidenceExtensions ? fact('Evidence files', pairs(recipe.evidenceExtensions)) : ''}
		${fact('Environment', pairs(recipe.environment))} ${fact('Tool folders', codes(recipe.workspaceFolders))}
		${recipe.closeSession ? fact('Close session', html`<code>${commandText(recipe.closeSession)}</code>`) : ''}
		${recipe.shellInstruction ? fact('Shell notes', recipe.shellInstruction) : ''}
		${recipe.delegatedInstruction ? fact('Delegated notes', recipe.delegatedInstruction) : ''}
	</dl>`
}

function catalogFailure(title: string, error: string) {
	return settingsPage(
		'/settings/recipes',
		title,
		['recipes'],
		html`<div data-region="recipe">
			${notice({ kind: 'fail', content: html`Checkmate cannot read the recipes. ${error}` })}
		</div>`
	)
}

function codeBlock(label: string, body: Html) {
	return html`<div class="e84-code">
		<div class="e84-code__bar"><span>${label}</span></div>
		${body}
	</div>`
}

function allRecipes() {
	return html`<div class="e84-actions">
		${button({ label: 'All recipes', href: '/settings/recipes', keyName: '←', keySpoken: false })}
	</div>`
}

function recipeHeading(name: string, purpose: string, badge: Html) {
	return html`<header class="e84-heading">
		<div class="e84-heading__text">
			<h3 class="e84-heading__title">${name}</h3>
			<p class="e84-lede">${purpose}</p>
		</div>
		${badge}
	</header>`
}

export function invalidRecipePage(workspace: string, file: string): Page | null {
	const { invalid, error } = readCatalog(workspace)
	if (error) return catalogFailure(file, error)
	const item = invalid.find((candidate) => fileName(candidate.path) === file)
	if (!item) return null
	const body = frame({
		title: `Recipe ${item.name}`,
		attrs: { 'data-region': 'recipe' },
		body: html`${recipeHeading(item.name, 'Checkmate does not use this recipe. A target, plan, run, or test that names it is refused.', invalidPill())}
			<section class="e84-sec" aria-labelledby="error">
				<h3 class="e84-section" id="error">Error</h3>
				${codeBlock('Error', html`<pre class="e84-code__pre" tabindex="0" data-error>${recipeProblem(item)}</pre>`)}
			</section>
			<dl class="e84-facts">
				${fact('Source', sourcePill(item.source))} ${fact('File', html`<code>${item.path}</code>`)}
				${fact('Fix', html`Edit this JSON file to fix the listed problems. The recipe appears in the list when it is valid.`)}
			</dl>
			${allRecipes()}`,
	})
	return settingsPage('/settings/recipes', file, ['recipes'], body)
}

function recipeDetail(entry: RecipeEntry) {
	const { recipe, jsonText } = entry
	const usage = recipe.usage?.join('\n')
	const usageText = entry.source === 'built-in' ? usage?.replace(agentOnly, '\n') : usage
	return frame({
		title: `Recipe ${recipe.name}`,
		attrs: { 'data-region': 'recipe' },
		body: html`${recipeHeading(recipe.name, recipe.purpose, sourcePill(entry.source))}
			${jumpLinks({
				links: [
					{ href: '#recipe', label: 'Recipe' },
					{ href: '#requires', label: 'Requires' },
					{ href: '#testing', label: 'Testing' },
					...(usage !== undefined ? [{ href: '#usage', label: 'Usage' }] : []),
					{ href: '#json', label: 'JSON' },
				],
			})}
			<section class="e84-sec" aria-labelledby="recipe">
				<h3 class="e84-section" id="recipe">Recipe</h3>
				${recipeFacts(entry)}
			</section>
			<section class="e84-sec" aria-labelledby="requires">
				<h3 class="e84-section" id="requires">Requires</h3>
				${entryPoints(recipe)} ${reachability(recipe)}
			</section>
			<section class="e84-sec" aria-labelledby="testing">
				<h3 class="e84-section" id="testing">Testing</h3>
				${testingFacts(recipe)}
			</section>
			${
				usage !== undefined
					? html`<section class="e84-sec" aria-labelledby="usage">
							<h3 class="e84-section" id="usage">Usage</h3>
							${codeBlock('Usage · read only', html`<pre class="e84-code__pre" tabindex="0" data-usage>${usageText}</pre>`)}
						</section>`
					: ''
			}
			${fold({
				key: 'section:json',
				title: 'Recipe JSON',
				headingId: 'json',
				body: codeBlock(
					'Recipe JSON · read only',
					html`<pre class="e84-code__pre" tabindex="0" data-json>${jsonText}</pre>`
				),
			})}
			${allRecipes()}`,
	})
}

export function recipePage(workspace: string, name: string): Page | null {
	const catalog = readCatalog(workspace)
	if (catalog.error) return catalogFailure(name, catalog.error)
	const entry = catalog.recipes.find(({ recipe }) => recipe.name === name)
	if (!entry) return null
	return settingsPage('/settings/recipes', name, ['recipes'], recipesLayout(workspace, catalog, entry))
}
