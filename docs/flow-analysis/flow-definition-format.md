# Novacura Flow Definition Format

How the JSON from `GET .../items/{id}/designer` (applications and components) is structured. Observed in 17 flows (3 applications, 14 components) on 2026-10-10. Re-check if Novacura changes the format. Analysis results for specific flows are not stored here.

## Layout
Top level: `name`, `itemType`, `packageInfo`, `headVersionId`, `assets` (referenced assets), `hasChanges`, `changeSetSize`, `data` (event list).

`data[]` events, by `type`:
- `step-created`: a step (`id`, `stepType`, `label`, `location`, `configuration`)
- `arrow-created`: a connection (`fromStep`, `toStep`, `arrowKind`: `sequence` = flow, `data` = data link only)
- `phrase-added` (`key`, `defaultValue`, `translations{lang: text}`), `languages-modified` (`languages[]`): flow-local phrases and translations; no phrasebook asset is needed for them
- `annotation-created`, `annotation-changed`, `item-moved`, `attachment-moved`: layout and notes only
- `output-variables-modified`, `module-added` (`name`, `moduleId`), `module-removed` (`moduleId`), `subworkflow-created` (`id`), `subworkflow-changed` (`id`, `event` = one event or a `batch` of events with its own steps and arrows and its own start step). A sub flow is entered through a `single-item` control with `subworkflowId`.

## Steps
`stepType` and `configuration.type` are different fields. Texts refer to phrases as `{Phrase.key}` or `{Phrase.key(arg)}`. Start and end steps have `configuration: null`.

| stepType | configuration.type | Key fields |
|---|---|---|
| start | start-step-configuration | `startConfiguration.type`: params, no-params, inbox |
| end | none | |
| user | user-step-configuration | `controls` (user-visible texts: `text`, `label`, `title`, `largeText`, `smallText`, `largeRowText`, `smallRowText`, `rowText`), `buttons[{label, arrowId}]`, auto-forward options |
| assignment | assignment-step-configuration | `assignments[{targetVariableName, template}]` |
| decision | decision-step-configuration | `routes[{label, arrowId, conditions, relation}]` (route labels are design-time names) |
| assertion | assertion-step-configuration | `conditions`, `errorMessage` (user-visible) |
| checkpoint | checkpoint-configuration | `title`, `text` |
| component | component-step-configuration | `componentId`, `targetVariableName`, `parameterExpression` |
| machine | machine-step-configuration | `command` (see below), `targetVariableName` |
| machine | script-step-configuration | REST script step |
| script | script-step-configuration | script without a REST connector |

Conditions are either `lowcode` (`lhsExpression`, `operator`, `rhsTemplate`) or `expression`.

**Flow variables:** a step reads an organisation's flow variable (Hub page "Variables") as `environment.<Name>`, by name, never by id: `{environment.AppOwner}` in a template, `environment.X` in a script or decision expression. Seen in assignment templates, scripts and decision conditions (31 downloaded definitions, 2026-12-22); not yet seen in SQL or module source, which are searched too. A flow often copies one to a variable of the flow first (`AppOwner := {environment.AppOwner}`) and uses that, so `{AppOwner}` in SQL is the flow's own variable, not the organisation's.

**Machine command:** `command.type` is `database-command` (`commandType`: nonQuery, singleValueQuery, singleRecordQuery, multiRecordQuery; `commandText` = SQL; `runAsTemplate` = run-as user, `isRunAsSigned`, `isSigned`, `loadingMessage`, `iteratorExpression`; `connector{id, name, type}`) or `email-command` (`from`, `to`, `cc`, `bcc`, `subject`, `body`, connector type Email.SendEmail).

**Script step:** `script` (FlowScript), `connector{id, name, type}`, `targetVariableName`, `loadingMessage`. With an Http.Rest connector the step is labeled `machine`; with no connector or File System it is labeled `script`. REST scripts either call functions of a module, or declare their own types and call `HTTP.*` directly with IFS paths like `/main|int|b2b/ifsapplications/projection|entity/v1/<Name>.svc/<EntitySet>`.

## Module source (`.flowscript`)
Auto-generated IFS modules start with a comment holding `#importSource("/main/ifsapplications/projection/v1/<Projection>.svc")` and `IFS Cloud 25.2 (25.2.4).` (version = the number in brackets). A module with an `#importSource` is a projection module; other modules are plain helper modules. Modules are children of the asset that uses them in the download hierarchy.

## How to analyze downloaded flows
1. Read all `.json` files that have `data` and `itemType`; the folder hierarchy is the dependency hierarchy. The same asset is downloaded once per place it is used, so deduplicate by (`name`, `itemType`, `headVersionId`).
2. Take steps from `step-created` events, including those in `subworkflow-changed` batches. Reachability: follow `sequence` arrows from the start step, per graph (main flow and each sub flow); a step joined by a `data` arrow (either direction) to a reached step is reached too (it feeds data, e.g. machine -> user step). The designer can also store a data arrow as a `sequence` arrow: a machine, script, assignment or table step whose arrow points to a reached step, and that has no incoming arrow except from other such steps, is its data source (a side arrow) and is reached too, and so is its side chain (confirmed with the user on Register shipment in Dachser, 2026-11-17; script and assignment steps added at the user's request 2026-12-02). In the Hub data seen so far every arrow is `sequence`. Steps not reached are "not connected": report them as one warning and leave them out of every other check and count (step tags, IFS usage, phrases).
3. Overview tags per connected step: user, assignment, decision, assertion, checkpoint, db (machine database), email (machine email), script (plus connector type, e.g. Http.Rest, FileSystem; no connector = plain script).
4. Wrong: database step without connector, run-as (`runAsTemplate`) or command text; empty script; unconfigured step; no start step. Warnings: script step calling `HTTP.*` directly instead of a module function, `SELECT *`, assertion without error message, decision with fewer than two routes, dead ends, sub flow that no control references.
5. IFS usage: views/tables from `FROM`/`JOIN`/`INSERT INTO` in SQL (any name, except CTE names and `EXTRACT(.. FROM ..)`/`TRIM(.. FROM ..)`; `_TAB` = table), PL/SQL package calls by pattern `<Package>.<Function>` (with or without arguments; schema prefix dropped) where `<Package>` is not an alias, sub-query alias, WITH name, PL/SQL variable/cursor or view of the same statement (not `a.b.c`, `x.y%TYPE`, `seq.NEXTVAL`), projections from module `#importSource`; direct `.svc` paths in scripts are projections called directly.
   APPs10 flows are flows with a step on a `Database.IFS10` connector (IFS Cloud uses `Database.Oracle` and Http.Rest). For them, every `<Name>_API.<Method>` call (comments and string literals excluded) is counted per step: flow, API, function, step, main/sub flow, command type, connector, count.
6. Phrases (connected steps only): "not used" = defined but not referenced anywhere in a connected step's configuration; "no translation" = missing for an enabled language; "missing phrase" = user-visible text (fields above, not decision route labels) without `{Phrase.…}`; similar phrases = same or near-identical default text under different keys.
7. Take counts from the files each time. Do not reuse old numbers. `lib/flow-analysis/analysis.js` implements all of this.
