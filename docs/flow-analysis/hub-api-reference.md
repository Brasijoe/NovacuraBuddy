# Novacura Hub API Reference

Single source of truth for the Hub API calls used in this project. Add every new call here.

**Base URL:** `https://build.novacura.com/admin` (FlowScript connector examples use `https://build.novacuradev.net/admin`)
**Auth:** `Authorization: Bearer <token>` (Buddy's background page adds it, from the Flow session token)
**Headers:** `X-Origin: FlowApplication` on every call; `Content-Type: application/json` on JSON bodies.
**Status key:** ✅ confirmed (seen working live) · 📄 from the FlowScript connector code, not yet seen live · 🔧 from the Flow Connect migration-tool code, marked confirmed there; not yet seen live
**Last verified against the log:** 2026-10-10 (68 calls, all HTTP 200)

## Path spelling gotchas

| Service | Spelling | Note |
|---|---|---|
| application | `organisations` (plural, "s") | The FlowScript code uses singular `organisation` for packages; that is wrong, plural works ✅ |
| admin-connector | `organisation` (singular) | |
| tags | `organizations` (with "z") | |
| connectors path | `/admin-connector/api/...` | The FlowScript `adminPath` has an extra `/admin` prefix; with the base URL above it is not needed ✅ |

## Security

| Call | Status |
|---|---|
| `GET /security/api/v3/user/whoAmI` | ✅ |

Returns `{globalAdmin, userBasicDto{id, subjectId, name, email, accountType, isActive}, organizations[{id, name, isEdgeEnabled, environments[{id, type, typeName, name, organizationId, kind, accessType, description, order}]}]}`. Environments seen: Development, Test.

## Application service

Prefix `/application/api/v2`. `{P}` = `/organisations/{orgId}/packages/{packageId}`.

**Asset scope:** *library* ("main") assets are available to every application in the organisation; *package* assets only to products in their package. In dependency responses `location: null` = library asset, otherwise `{packageId, packageName}`.

### Packages and contents

| Call | Returns | Status |
|---|---|---|
| `GET /organisations/{orgId}/packages` | Package[] `{id, name, dateCreated, icon, color, createdBy, modifiedAt, modifiedBy}` | ✅ |
| `GET {P}/products` | Applications, portal pages and automations (`type`: `application` \| `page` \| `automation`). An automation's `versionInfo.assets` has the component it runs (`usedIndirectly: false`) and everything that uses (`true`) | ✅ |
| `GET {P}/automations/{productId}` | One automation: the product plus `assetDto{assetId, assetVersionId, …}`, the component it runs (HAR 2026-12-22). Not called by Buddy, the product list is enough | ✅ |
| `GET {P}/assets` | Package assets (`type`: `module` \| `component` \| `phrasebook`) | ✅ |
| `GET /organisations/{orgId}/assets` | Library assets (shape assumed the same as package assets; the only logged call returned `[]`) | ✅ |
| `GET {P}/assets/{assetId}` | Single Asset | 📄 |

Product and asset items share this shape: `{id, name, type, description, dateCreated, color, mainBranch{id, headVersionId, headVersionNumber, lastSavedDate, lastSaveUserId, versionInfo{parameterType, resultType, assets[{assetId, assetVersion, usedIndirectly, offeredParameterType, requiredResultType}], errors, isInbox}, latestCommitted{id, comment, timestamp, versionNumber, basedOnId, versionInfo}|null}, tagIds}`. Products add `icon`, `showInClients`, `architecture`, `extensionProperties`.

### Create / update asset or application

| Call | Body | Status |
|---|---|---|
| `POST {P}/assets` | `{"name", "description", "color", "tagIds": [], "type": "module"\|"component"\|"phrasebook"}` | ✅ (FlowScript expects 201 + Asset) |
| `PUT {P}/assets/{assetId}` | Same DTO with all fields (`name`, `description`, `color`, `type`, `tagIds`); expects 200 + Asset | 📄 |
| `POST {P}/products` | `{"name", "description", "tagIds": [], "icon": "default", "color", "type": "application", "showInClients": true}`. Creates an application; a different call and body from `POST {P}/assets` | 🔧 |

### Items (designer, code, versions)

`{item}` = `/organisations/{orgId}/items/{assetId}`

| Call | Purpose | Status |
|---|---|---|
| `GET /organisations/{orgId}/items/{itemId}/designer` | Application or component definition `{name, itemType, packageInfo, headVersionId, eTag, lastCommittedVersionId, lastCommittedVersionNumber, lastCommittedAt, lastSavedAt, lastSaveAuthor (user id), hasChanges, changeSetSize (seen 2026-11-19), assets[{assetId, assetVersion, usedIndirectly}], data[]}`. `data` events: `step-created` (`stepType`: start, end, user, machine, assignment, decision, checkpoint, assertion, component), `arrow-created` (`fromStep`, `toStep`), `phrase-added`, `languages-modified`, `attachment-moved`. Machine step: `configuration.command{commandType, commandText, connector}`; component step: `configuration.componentId` | ✅ applications, components · ⚠️ portal pages |
| `POST {item}/designer` | Save an application or component definition. Body `{assets[{assetId, assetVersion, offeredParameterType}], parameterTypeExpression, resultTypeExpression, errors: 0, isInbox, hasSuitcase: false, architecture: "sequential", data[], updates: []}`. `offeredParameterType` is required (use `"{}"`), otherwise 400. `data[]` = designer events (see the flow definition doc); `type` must be the first key of each event (otherwise 500); use `{type: "configuration-changed", stepId, configuration}` for existing steps (resending `step-created` duplicates the step). Returns 200 with an empty body; the new eTag is in the `ETag` response header | 🔧 |
| `POST {item}/commit` | Commit an application or component. Body `{message, eTag}`; `eTag` comes from the `GET .../designer` response body | 🔧 |
| `GET {item}/module` | What the module editor (`/admin/design/module-editor/organizations/{orgId}/modules/{itemId}`) loads for a module. JSON; response body not captured in the HAR, shape unknown. | ✅ call seen · ⚠️ shape unknown |
| `GET {item}/designerXml/{versionId}` | Module source as XML `<Module><Name/><Source/></Module>`; may start with `<?xml … encoding="utf-16"?>` and namespace declarations; `Source` is the FlowScript. `versionId` = the module's `headVersionId`. Text is XML-escaped (`-&gt;`). Verified in the log for the auto-generated module `CConvListHandling` (header comment: `#importSource("/main/ifsapplications/projection/v1/CConvListHandling.svc")`, generation date/build, `IFS Cloud 25.2 (25.2.4).`) | ✅ |
| `POST {item}/designerXml/{versionId}` | Save module source. `Content-Type: text/plain`, `If-Match: *`, body = the XML | 📄 |
| `POST {item}/tasks/{versionId}` | Reset module tasks. Same headers; body `{"$t":"NovaCura.Flow.Engine.Model.ConnectorTaskCollection","$v":1,"d":{}}` | 📄 |
| `POST {item}/data/{versionId}` | Save module data. Same headers; body `{name, source}` | 📄 |
| `POST {item}/branches/{branchId}/validate` | Body `{"assets": []}` → `{snapshot, errors[{message, errorSiteItemId, assetId}]}` | 📄 |
| `PUT {item}/branches/{branchId}` | Body `{headVersionId, parameterType:"{}", resultType:"{}", isInbox:false, snapshotToken, numberOfErrors:0}` | 📄 |
| `POST {item}/branches/{branchId}/commit` | Body `{headVersionId, commitMessage}` → new `mainBranch` (use its `headVersionId`) | 📄 |

**Module commit sequence** (📄): get asset → `designerXml` POST → `tasks` POST → `data` POST → `validate` → branch `PUT` → `commit` → `designerXml` POST again with the new head version id.

**Application/component save sequence** (🔧): create (`POST {P}/products` or `POST {P}/assets`) → `POST {item}/designer` → `GET {item}/designer` (read `eTag`) → `POST {item}/commit`.

### Dependencies (consists-of / used-by)

| Call | Returns | Status |
|---|---|---|
| `GET {P}/products/{productId}/consists-of` | Assets an application or portal page uses, fully nested (portal page: HAR 2026-12-22; the applications its buttons open are not in it). For an automation: the component it runs (from the Hub's own code, answer not captured) | ✅ · ⚠️ automations |
| `GET /organisations/{orgId}/assets/{assetId}/consists-of` | Assets a component uses, nested (modules and phrasebooks have none). Works for library and package assets (verified with a component that has children) | ✅ |
| `GET /organisations/{orgId}/assets/{assetId}/used-by` | Applications and portal pages using the asset, each with the chain of assets down to it (logged for package modules and components). Applications have no used-by | ✅ |

Entry shape (all three): `{id, name, icon, color, state, type, location, mainBranchId, headVersionId, consistsOf[]}`. `headVersionId` is the version id for `designerXml/{versionId}`. It is the newest version, not the one the user is linked to: that is `assetVersion` in the user's own `assets[]` (a committed version, sometimes older than `latestCommitted.id`; HAR 2026-11-19 and 2026-12-22). `headVersionId` is the working copy after the last commit, so it differs from `latestCommitted.id`. Reading a committed module version with `designerXml` is ⚠️ not yet checked live (the analysis falls back to `headVersionId`).

### Designer editor calls (seen in a browser HAR)

| Call | Returns | Status |
|---|---|---|
| `GET {item}/available-assets` | Assets the item may use (same shape as package assets; includes `versionInfo.hasSuitcase`). Phrasebook assets would be listed here with `type: phrasebook` | ✅ |
| `GET {item}/versions/{versionId}/committed` | A committed (older) version of an application or component. The designer calls it when `/admin/design/designer/organizations/{org}/items/{item}/versions/{versionId}` is open (HAR capture 2026-11-19, 200, `application/json`). Response body was not in the capture: the extension accepts a definition with `data[]` at the top or one level inside another object. Confirm the shape on first real use | ✅ call · ⚠️ shape |
| `POST /admin/version/api/v2/organization/{orgId}/versions/batch` | Body `[{itemId, versionId}, …]` → `[{versionId, itemId, number (string, e.g. "207"), timestamp, createdBy (user id), comment, checksum, assets[{assetId, versionId, usedIndirectly, parameterType, resultType}], errors, isInbox, hasSuitcase, parameterType, resultType}]` (HAR with answer 2026-11-19). The extension uses it for version numbers, times and who committed | ✅ |
| `GET /admin/version/api/v2/organization/{orgId}/item/{itemId}/version/{versionId}?max=30` | Version history of an item, newest first, starting at `versionId` → `{data: [versions, same shape as versions/batch], nextVersionId}` (page on with `nextVersionId` until null). Found in the Hub's own code (historyService.getHistory, 2026-12-02); not yet seen called in a HAR. The extension starts at the designer's `lastCommittedVersionId` (or `headVersionId`) | ⚠️ from code |
| `POST {pkg}/deploymentoverview` | Body `{environments: [environment objects as from the environment list]}` (the Hub sends every environment except Development) → `{packageName, products[item shape], environments[{environmentId, environmentName, environmentType, environmentKind, accessType, order, deployments[{productId, productVersionId, assets[{assetId, assetVersion, usedIndirectly}]}]}]}` (HAR 2026-11-19, deployment overview page `#/organization/{org}/applications/deploy/{pkg}`) | ✅ |
| `GET /security/api/v3/environment/organization/{orgId}` | Environments `[{id, type (0 Dev, 1 Test, …), typeName, name, organizationId, kind, accessType, description, order, edgeConfig, createdAt, createdBy, modifiedAt, modifiedBy}]` (HAR 2026-11-19) | ✅ |
| `GET /security/api/v3/user/organization/{orgId}` | Users of the organisation `[{id, subjectId, name, email, accountType, isActive, isSynchronized, status}]` (HAR 2026-11-19; large) | ✅ |
| `GET /security/api/v3/user/{userId}/organization/{orgId}` | Called by the designer for the signed-in user (HAR 2026-11-19, answer not captured). Fallback only | ⚠️ |
| `GET /organization/api/v1/languages/{orgId}` | `{organizationId, languages[{code, name}]}`: languages enabled for the organisation | ✅ |
| `GET /variables/api/organizations/{orgId}/administration/variables` | Organisation variables `[{id, name, description, type (e.g. oneValuePerEnvironment), values[{environmentId, value}]}]`. Called by the Hub's Variables page (HAR 2026-12-22). The page lists only type `oneValuePerEnvironment`. Flows refer to a variable by `name` only | ✅ |
| `POST /designer/hub/negotiate?negotiateVersion=1` then `wss://…/designer/hub/?id=…&access_token=…` | SignalR hub used for live editing; the client sends `JoinDocument(itemId)` and receives `Connected`, `UserJoined`. No phrase data | ✅ |

No phrase or translation call appears in either HAR (flow editor, module editor). There is no separate phrase or translation endpoint seen: phrases are `phrase-added` events in the `designer` JSON (see the flow definition doc).

### Designer web app (not an API)

`https://build.novacura.com/admin/design/designer/organizations/{orgId}/items/{itemId}` opens an item in the browser ✅. The Hub home is hash-routed: `https://build.novacura.com/#/organization/{orgId}/applications/package/{packageId}` shows a package ✅; other `#/organization/{orgId}/…` routes are organisation pages. The files it loads from `/admin/design/` (`main-*.js`, `chunk-*.js`, CSS) are the designer's own UI code, identical for every item, and contain no flow data. Flow data comes from the `.../designer` call above.

## Portal pages (board service)

Host `https://api.novacura.com`, not under `/admin`. Headers seen: `X-OrgId`, `X-EnvId`, and `X-Schema-Revision: 6` on the content call. Captured on board.novacura.com (HAR 2026-12-22). That the Hub's own token is accepted here is assumed, not yet seen.

| Call | Returns | Status |
|---|---|---|
| `GET /board/api/v2/organizations/{orgId}/environments/{envId}/pages` | `[{id, appPackageId, title, displayTitle, description, order, parentId, showInNavigation, assets}]`. `id` = the product id in the Hub. Captured for the Development environment. Not called by Buddy | ✅ |
| `GET /board/api/v3/organizations/{orgId}/environments/{envId}/pages/{pageId}/content` | `{containers[{title, portlets[{title, portletType, configuration}]}], phrasebook}`. `configuration` is JSON as text: `dataComponent{id, type: 1}`, `crud.id`, `listOfValue.id` (components, also in consists-of) and `customButtonsConfiguration` (a list, or `{buttons: []}`) with `{buttonId, id, type, name}`; `type: 0` = `id` is an application | ✅ call · ⚠️ with the Hub token |

## Connectors

| Call | Returns | Status |
|---|---|---|
| `GET /admin-connector/api/organisation/{orgId}/connectors` | `[{id, name, type (e.g. Http.Rest), typeDisplayName, description}]` | ✅ |

## Code generation

| Call | Purpose | Status |
|---|---|---|
| `GET /code-gen/build-number` | Service build number (text) | 📄 |
| `POST /code-gen/api/v1/flowscript/generate/Queryable` | Generate FlowScript module from IFS OData CSDL. Body `{csdlXml, projectionSubPath, openApiJson?}`; returns code as text. Large payloads can be sent as binary | 📄 |

## Tags

| Call | Returns | Status |
|---|---|---|
| `GET /tags/api/organizations/{orgId}/domains/applications/tags` | `[{id, name, color}]` | 📄 |

