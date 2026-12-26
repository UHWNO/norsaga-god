# NorSaga v0.4.0 development integration

Development branch: `norsaga-v0.4.0-dev`.

- NorSaga starting revision: `08d81b0b25a16c6bd488ab6c408d9eecc408a961`.
- Upstream revision: `7a75f73ec010794d7ce458e7bc297a6c790b4c78` (26 December 2026).
- The merge includes the upstream application, Data Library, map and rendering interfaces, new voice/chat/Omnibar, Context and mobile layouts, timeline, fleet models, vessel bridge, new feeds, stories and security changes.
- NorSaga's published layer-state tokens 3, 4 and 5 keep Aurora, Offshore Oil & Gas and Offshore Wind. GNSS Integrity, Air Quality and S2 GhostMaps use 03, 04 and 05 on this fork. Santa Tracker uses 06. Existing map enumeration codes keep their positions; City Map is appended to the short-link codec.
- The protected access service, Norwegian and Baltic harbor feeds, BarentsWatch merge, GFW enrichment, offshore layers, Aurora, maritime region chooser and branding are carried into the integration. The pre-existing NorSaga-specific workspace and account copy remains in English alongside the upstream localized interface.

## Public Christmas replay

The standalone static page is at `/santa/`. It shares the authored Santa route and model with the independent authenticated layer, but loads no protected provider or application APIs. `npm run build` also builds its isolated Cesium assets into `dist/santa`. The Natural Earth basemap is bundled, so it does not depend on an authenticated map key. The published public URL is `https://godseye.norsaga.com/santa/`.

The protected v0.2.1 production application currently serves the public replay through an allowlist for that one static path. Its existing production files and private API routes otherwise retain their previous version. The separate v0.4.0 branch must not be treated as a verified production release until regression and deployment checks pass.

`marketing/christmas-2026.html` is the unsent Christmas email design. Its CTA and images use the isolated public URL.

## Verification and release gate

The original branch was retained in its own worktree. The new development build has passed, and a loopback authenticated browser fixture verified startup, the maritime launcher, NorSaga branding and Santa layer enable/replay controls. The public replay was exercised independently in a browser, and the live host returned 200 for its page/model/hero and 401 for unauthenticated vessel and account endpoints. The root and user guide still redirect to sign-in.

The initial complete suite ran 25,054 tests (24,953 passed, 93 failed, 8 skipped). It began before several compatibility fixes. A subsequent run of the 45 affected files passed 633 of 658 tests. Two further failures, the missing operating-area navigation refusal and public camera metadata, were fixed and their 10-test follow-up passed. The latest production build passed. The remaining failures included legacy Cesium access and input ownership in the offshore and Aurora layers, voice tool contract and prompt sizing, and upstream tests pinned to older UI markup and HUD behavior. The complete suite needs to be repeated on the new revision, and the maritime providers tested with live configuration, before the protected application is production-qualified.

The currently published public replay is independent of this gate. It was also checked after publication for the Oslo waypoint, the chase camera, the full Christmas Eve route, and unauthenticated access to public assets. Requests to the private application and data APIs required authentication. The email is prepared as a draft and was not sent.
