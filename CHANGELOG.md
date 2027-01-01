# Changelog

## [0.20.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.19.3...garmin-mcp-app-v0.20.0) (2027-01-01)


### Features

* add get-activity-track tool for downsampled GPS tracks ([#123](https://github.com/chenhunghan/garmin-mcp-app/issues/123)) ([e960c5f](https://github.com/chenhunghan/garmin-mcp-app/commit/e960c5f8c3492283a65fdb2ef49445471f09cb47))
* **skills:** add course-routes workflow skill ([#121](https://github.com/chenhunghan/garmin-mcp-app/issues/121)) ([bf17f38](https://github.com/chenhunghan/garmin-mcp-app/commit/bf17f38a114fde73ef40c9dc98d4a9150681895d))

## [0.19.3](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.19.2...garmin-mcp-app-v0.19.3) (2026-12-31)


### Bug Fixes

* **courses:** validate track point coordinates before import, name tracks in merge note ([#119](https://github.com/chenhunghan/garmin-mcp-app/issues/119)) ([c607681](https://github.com/chenhunghan/garmin-mcp-app/commit/c607681f1cdcf763519e477f8454b88f7cf2e705))

## [0.19.2](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.19.1...garmin-mcp-app-v0.19.2) (2026-12-31)


### Bug Fixes

* **courses:** merge GPX track segments before Garmin import ([#117](https://github.com/chenhunghan/garmin-mcp-app/issues/117)) ([f2b9fd9](https://github.com/chenhunghan/garmin-mcp-app/commit/f2b9fd938ea25af7dbc5b0549c8da092948a1fbd))

## [0.19.1](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.19.0...garmin-mcp-app-v0.19.1) (2026-12-31)


### Bug Fixes

* **courses:** fill sourceTypeId and startPoint on course save ([#115](https://github.com/chenhunghan/garmin-mcp-app/issues/115)) ([f76cdb3](https://github.com/chenhunghan/garmin-mcp-app/commit/f76cdb3fe102ea8797cba2ffad1b7891be7e6825))
* **deps:** bump the npm_and_yarn group across 1 directory with 3 updates ([#114](https://github.com/chenhunghan/garmin-mcp-app/issues/114)) ([ce93e83](https://github.com/chenhunghan/garmin-mcp-app/commit/ce93e83c4ef943abae86d00a951daaaacd0764c5))

## [0.19.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.18.3...garmin-mcp-app-v0.19.0) (2026-12-31)


### Features

* add course tools to create courses from GPX ([#110](https://github.com/chenhunghan/garmin-mcp-app/issues/110)) ([9ad7738](https://github.com/chenhunghan/garmin-mcp-app/commit/9ad7738b8f99694bf3db4330207be5230067634b))
* add eight knowledge skills with references over MCP ([#109](https://github.com/chenhunghan/garmin-mcp-app/issues/109)) ([708bb40](https://github.com/chenhunghan/garmin-mcp-app/commit/708bb40d6fe26544105b9c4d17aee559f1fb377b))


### Bug Fixes

* **deps-dev:** bump axios ([#108](https://github.com/chenhunghan/garmin-mcp-app/issues/108)) ([5057a12](https://github.com/chenhunghan/garmin-mcp-app/commit/5057a1274730ebd39c40d8f48eb0f6c63d714ffc))
* label units and shape payloads across tools ([#111](https://github.com/chenhunghan/garmin-mcp-app/issues/111)) ([6f39e0a](https://github.com/chenhunghan/garmin-mcp-app/commit/6f39e0a7a08b76497de1ed22cc5169fea65fc4a5))

## [0.18.3](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.18.2...garmin-mcp-app-v0.18.3) (2026-12-25)


### Bug Fixes

* stop guesses at your own password from many addresses ([#105](https://github.com/chenhunghan/garmin-mcp-app/issues/105)) ([7ebd393](https://github.com/chenhunghan/garmin-mcp-app/commit/7ebd39398441d891452f79de940d078abbafca0b))

## [0.18.2](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.18.1...garmin-mcp-app-v0.18.2) (2026-12-25)


### Bug Fixes

* **workouts:** a boolean additionalProperties in the workout tools' schema ([#102](https://github.com/chenhunghan/garmin-mcp-app/issues/102)) ([c3a646f](https://github.com/chenhunghan/garmin-mcp-app/commit/c3a646f8af26ce9028f025f1af249e00df7f8499))
* **workouts:** send every field of a workout, and take back what get-workout gave ([#104](https://github.com/chenhunghan/garmin-mcp-app/issues/104)) ([bd8dee4](https://github.com/chenhunghan/garmin-mcp-app/commit/bd8dee451180a2aa2a050dde751dd1b8198e8635))

## [0.18.1](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.18.0...garmin-mcp-app-v0.18.1) (2026-12-25)


### Bug Fixes

* answer again when Garmin takes a question and never replies ([7b740f5](https://github.com/chenhunghan/garmin-mcp-app/commit/7b740f5834da8064a6c753851924d4aab72fc451))
* answer again when the app was closed while a briefing or a replay loaded ([7b740f5](https://github.com/chenhunghan/garmin-mcp-app/commit/7b740f5834da8064a6c753851924d4aab72fc451))
* don't ask for your Garmin password when Garmin is only having trouble ([7b740f5](https://github.com/chenhunghan/garmin-mcp-app/commit/7b740f5834da8064a6c753851924d4aab72fc451))
* keep working when the first visitor leaves while the encryption key loads ([7b740f5](https://github.com/chenhunghan/garmin-mcp-app/commit/7b740f5834da8064a6c753851924d4aab72fc451))

## [0.18.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.17.0...garmin-mcp-app-v0.18.0) (2026-12-25)


### Features

* assistants may use this in routines, and are told to be proactive ([#99](https://github.com/chenhunghan/garmin-mcp-app/issues/99)) ([15056ea](https://github.com/chenhunghan/garmin-mcp-app/commit/15056ea6d8b32ed41b146dfad9dc10bb6908d61d))


### Bug Fixes

* ask for the real map again when the map service was too busy ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* count seven days in the run planner's weekly volume, up to the day asked about ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* count the activities of an earlier day in its briefing ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* count wrong passwords also after a right invite code ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* don't show a value Garmin doesn't have as 0 ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* draw the day's highest Body Battery, not the points gained ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* end the assistants connected with a Garmin account that isn't the owner's anymore. If you ever moved your server to another Garmin account, open Settings, Your Garmin, Disconnect all assistants, then connect yours again: otherwise someone who connected with the old account could still see your data ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* find a saved workout by name among all of them, not only the first 20 ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* keep the 3D replay playing while the real map loads, or can't be loaded ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* keep two people's Garmin apart when the server moves to another account ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* leave nothing behind from a login still running when its person is removed ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* leave today out of the dashboard's daily steps ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* let people ask about another week or other metrics after one question ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* make at most 20 Garmin logins in any 15 minutes ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* move through the run on the timeline where 3D isn't available ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* put the dashboard's date marks on the right day after the clocks change ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* remove someone completely, also when it stopped halfway ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* say what couldn't be loaded, instead of that there's none ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* say what the run planner couldn't load, instead of "0 km, 0 runs" ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* say when a workout may have been saved, so it isn't saved twice ([#95](https://github.com/chenhunghan/garmin-mcp-app/issues/95)) ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* show a pace of 4:00 as 4:00, not 3:60 ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* show the day asked about in the run planner, not always today ([e20f93a](https://github.com/chenhunghan/garmin-mcp-app/commit/e20f93a1318f78c344202289377c006a2f8ecae1))
* show the stress chart in the time of the place where the day was ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* stay logged out when you log out while a login is still running ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))
* stop charts from freezing or showing the wrong day, week or value ([#97](https://github.com/chenhunghan/garmin-mcp-app/issues/97)) ([d048b58](https://github.com/chenhunghan/garmin-mcp-app/commit/d048b58791f2f393f3874c123f0daa3d39b1f849))
* work again after the server's key couldn't be read for a moment ([6e7f358](https://github.com/chenhunghan/garmin-mcp-app/commit/6e7f35883d27d51b9922de4a3fb7ca3c5708a964))

## [0.17.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.16.0...garmin-mcp-app-v0.17.0) (2026-12-23)


### Features

* show at once that a pressed button's answer is on its way ([#91](https://github.com/chenhunghan/garmin-mcp-app/issues/91)) ([f7bcb4d](https://github.com/chenhunghan/garmin-mcp-app/commit/f7bcb4d2905b1178a62c88326665644eba9826db))


### Bug Fixes

* open settings without waiting for GitHub ([#94](https://github.com/chenhunghan/garmin-mcp-app/issues/94)) ([c18eaee](https://github.com/chenhunghan/garmin-mcp-app/commit/c18eaee1e056dbee944eb51926e31d34ffee5245))

## [0.16.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.15.2...garmin-mcp-app-v0.16.0) (2026-12-23)


### Features

* sign in from any assistant on your own computer, and share one sign-in safely ([#87](https://github.com/chenhunghan/garmin-mcp-app/issues/87)) ([dfdf868](https://github.com/chenhunghan/garmin-mcp-app/commit/dfdf8685be3aff2bc0d16cd4fae97171546c96cb))
* **worker:** ask one thing at a time on every page ([#88](https://github.com/chenhunghan/garmin-mcp-app/issues/88)) ([a734ef8](https://github.com/chenhunghan/garmin-mcp-app/commit/a734ef84c6ead868206859295285d678b0491027))

## [0.15.2](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.15.1...garmin-mcp-app-v0.15.2) (2026-12-23)


### Bug Fixes

* never answer one account from another account's cached data ([#85](https://github.com/chenhunghan/garmin-mcp-app/issues/85)) ([1dc534f](https://github.com/chenhunghan/garmin-mcp-app/commit/1dc534f85f685d95078c54043b3f55cca55ea877))

## [0.15.1](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.15.0...garmin-mcp-app-v0.15.1) (2026-12-23)


### Bug Fixes

* **deps:** update the MCP SDK, OAuth provider, wrangler, zod and vitest ([#82](https://github.com/chenhunghan/garmin-mcp-app/issues/82)) ([e8ffa49](https://github.com/chenhunghan/garmin-mcp-app/commit/e8ffa4996fdd01814adfede272de9ad1bf14e3cc))
* **updater:** never drop a release's wrangler.jsonc change when a copy updates ([#80](https://github.com/chenhunghan/garmin-mcp-app/issues/80)) ([3296463](https://github.com/chenhunghan/garmin-mcp-app/commit/32964637931b818e3921af20882b0b38a62380ec))
* **worker:** count Garmin logins before making them, and move HTTP to HTTPS ([#81](https://github.com/chenhunghan/garmin-mcp-app/issues/81)) ([3e918bc](https://github.com/chenhunghan/garmin-mcp-app/commit/3e918bc107f6dac1713cab057dd891d01ec515a3))

## [0.15.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.14.0...garmin-mcp-app-v0.15.0) (2026-12-21)


### Features

* **skills:** ship coaching skills over MCP (SEP-2640) ([#77](https://github.com/chenhunghan/garmin-mcp-app/issues/77)) ([a6e8e4b](https://github.com/chenhunghan/garmin-mcp-app/commit/a6e8e4bcfde22bff1df9c38ca7d5bd9781934d85))

## [0.14.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.13.2...garmin-mcp-app-v0.14.0) (2026-12-20)


### Features

* **gear:** add lifetime distance and % of limit used to get-gear ([#74](https://github.com/chenhunghan/garmin-mcp-app/issues/74)) ([47f5e87](https://github.com/chenhunghan/garmin-mcp-app/commit/47f5e87bce79dd4c889364ee638ecc7d20ffed30))
* **training-plan:** add get-training-plan for the active Garmin plan ([#75](https://github.com/chenhunghan/garmin-mcp-app/issues/75)) ([33db2ca](https://github.com/chenhunghan/garmin-mcp-app/commit/33db2cadc7c46c29b6935f31f39e331d0d7fa7bd))


### Bug Fixes

* close token refresh and household races found by model checking ([#73](https://github.com/chenhunghan/garmin-mcp-app/issues/73)) ([df68428](https://github.com/chenhunghan/garmin-mcp-app/commit/df684281ce9d99c4b9f032ae707bc99c2deb6cf4))
* **deps-dev:** bump the npm_and_yarn group across 1 directory with 2 updates ([#72](https://github.com/chenhunghan/garmin-mcp-app/issues/72)) ([9147dc0](https://github.com/chenhunghan/garmin-mcp-app/commit/9147dc0e9b4e890347075eb4dd7a9591d3ff4822))

## [0.13.2](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.13.1...garmin-mcp-app-v0.13.2) (2026-12-14)


### Bug Fixes

* **updater:** bootstrap auto-updates in Cloudflare copies that drop .github ([#70](https://github.com/chenhunghan/garmin-mcp-app/issues/70)) ([3f2b321](https://github.com/chenhunghan/garmin-mcp-app/commit/3f2b3218ccade965b680c9276414ecfb70834705))

## [0.13.1](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.13.0...garmin-mcp-app-v0.13.1) (2026-12-11)


### Bug Fixes

* **deps:** bump cross-spawn ([#60](https://github.com/chenhunghan/garmin-mcp-app/issues/60)) ([7801776](https://github.com/chenhunghan/garmin-mcp-app/commit/78017761e4266ad28885ad62156b7e541d88004f))
* **worker:** enable workers.dev explicitly ([#67](https://github.com/chenhunghan/garmin-mcp-app/issues/67)) ([268fd39](https://github.com/chenhunghan/garmin-mcp-app/commit/268fd39e602b543d6772830cf59761a0309b6290))

## [0.13.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.12.0...garmin-mcp-app-v0.13.0) (2026-11-18)


### Features

* **worker:** household members, generated encryption key, self-updating copies ([#57](https://github.com/chenhunghan/garmin-mcp-app/issues/57)) ([4caf554](https://github.com/chenhunghan/garmin-mcp-app/commit/4caf5540f5efd13e3561516debaa6b6b55b84333))

## [0.12.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.11.0...garmin-mcp-app-v0.12.0) (2026-11-11)


### Features

* self-hosted Cloudflare Worker (remote MCP) with OAuth and an encrypted token vault ([#51](https://github.com/chenhunghan/garmin-mcp-app/issues/51)) ([8a51139](https://github.com/chenhunghan/garmin-mcp-app/commit/8a51139dc7162af7abdb3e6932ee0c8f98c7d55b))


### Bug Fixes

* view tools give their data to Claude Code ([#56](https://github.com/chenhunghan/garmin-mcp-app/issues/56)) ([50cafde](https://github.com/chenhunghan/garmin-mcp-app/commit/50cafde692987eb1bad712f52b18bfa702081907))

## [0.11.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.10.0...garmin-mcp-app-v0.11.0) (2026-11-02)


### Features

* **replay:** a glowing line along the path run so far, dust kicked up behind the runner ([6403c50](https://github.com/chenhunghan/garmin-mcp-app/commit/6403c5055007ecf52159016e7f49b75e75ca52e6))
* **replay:** a glowing wake behind the runner instead of the route on the ground; feet never sink ([2725b81](https://github.com/chenhunghan/garmin-mcp-app/commit/2725b810cc1ba9625f8d9d4c1ce58f1f02b158cc))
* **replay:** close-up trees grown with EZ-Tree, dressed by their mapped genus ([3236168](https://github.com/chenhunghan/garmin-mcp-app/commit/32361689fbee9be1af4c34ba5c90ed3727c40e5c))
* **replay:** faster runs move like faster runners ([25afee1](https://github.com/chenhunghan/garmin-mcp-app/commit/25afee1710d33217961fcbe853498729c195789e))
* **replay:** runner moves its trunk and arms from motion capture, wears running kit ([8482652](https://github.com/chenhunghan/garmin-mcp-app/commit/8482652ef1cd8755b5729fc5b208627c85f5bd93))
* **replay:** scanned grass blades and flowers in mapped grass ([39d7b50](https://github.com/chenhunghan/garmin-mcp-app/commit/39d7b50ab63019a0b69dfde80c76034f523aea99))
* **replay:** scanned ground, road and wall materials and sky-photo light from an asset pack ([5245102](https://github.com/chenhunghan/garmin-mcp-app/commit/524510229a88ef4955a653f8f507de80a6da6fa9))
* **replay:** street furniture and lamps from OpenStreetMap, lit at night ([a36bbdc](https://github.com/chenhunghan/garmin-mcp-app/commit/a36bbdc0e8093a8374f1bcaeacf89efdacdddb59))
* **workouts:** unschedule-workout removes one calendar entry and keeps the workout ([#52](https://github.com/chenhunghan/garmin-mcp-app/issues/52)) ([bed3067](https://github.com/chenhunghan/garmin-mcp-app/commit/bed30679e85bde62416b6fde879e036bafcee534))


### Bug Fixes

* **demo:** yesterday's run is always the easy negative split ([fa59f34](https://github.com/chenhunghan/garmin-mcp-app/commit/fa59f34eb013840cca805c00203f580a3946aca0))
* **deps:** bump fast-uri ([#50](https://github.com/chenhunghan/garmin-mcp-app/issues/50)) ([29bcbe3](https://github.com/chenhunghan/garmin-mcp-app/commit/29bcbe3e224d28d30060c88a1ab70dd570150207))
* **deps:** bump the npm_and_yarn group across 1 directory with 5 updates ([#48](https://github.com/chenhunghan/garmin-mcp-app/issues/48)) ([6366a24](https://github.com/chenhunghan/garmin-mcp-app/commit/6366a2442a2513f9e153b4dd534b1182acd09bdd))
* **replay:** credit the motion capture as CMU asks ([438c0e5](https://github.com/chenhunghan/garmin-mcp-app/commit/438c0e5c5cc1c8129c6ed75ad1cfe8848124381c))
* **replay:** flowers grow in dense one-kind patches that thin the grass ([56e7b24](https://github.com/chenhunghan/garmin-mcp-app/commit/56e7b2453feaee980b32b3e647ecf3a567db39f2))
* **replay:** no gap in the route under the runner, fewer merged lamp pools, twig-sized leaves ([bffa454](https://github.com/chenhunghan/garmin-mcp-app/commit/bffa454c0dcb4b54e1e58fe5fc2ce5537e53fd6b))
* **replay:** on narrow views the metric panels fill both columns again ([#53](https://github.com/chenhunghan/garmin-mcp-app/issues/53)) ([a95c819](https://github.com/chenhunghan/garmin-mcp-app/commit/a95c8196db1cba6d13f076e6321a9cad0917e69c))
* **replay:** the horizon ground no longer rises through the route area and hides the runner's legs ([6011eb4](https://github.com/chenhunghan/garmin-mcp-app/commit/6011eb4c56b192611a72634914be6360ee698d52))

## [0.10.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.9.1...garmin-mcp-app-v0.10.0) (2026-10-15)


### Features

* 3D run replay with real terrain, OpenStreetMap city and a MakeHuman runner ([#46](https://github.com/chenhunghan/garmin-mcp-app/issues/46)) ([b9edb71](https://github.com/chenhunghan/garmin-mcp-app/commit/b9edb71b29e50cb3f15e5d1be1e967dc181baeb1))


### Bug Fixes

* **deps:** bump shell-quote ([#45](https://github.com/chenhunghan/garmin-mcp-app/issues/45)) ([4c9277a](https://github.com/chenhunghan/garmin-mcp-app/commit/4c9277a71f92defc36ce3f74af7e5f01c2f36ce8))

## [0.9.1](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.9.0...garmin-mcp-app-v0.9.1) (2026-10-08)


### Bug Fixes

* wait for npm before publishing to the MCP Registry ([#43](https://github.com/chenhunghan/garmin-mcp-app/issues/43)) ([dea4b26](https://github.com/chenhunghan/garmin-mcp-app/commit/dea4b26b892ac8f963f8102c36920c750926d1c3))

## [0.9.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.8.0...garmin-mcp-app-v0.9.0) (2026-10-08)


### Features

* publish to npm and the MCP Registry ([#40](https://github.com/chenhunghan/garmin-mcp-app/issues/40)) ([ee9d057](https://github.com/chenhunghan/garmin-mcp-app/commit/ee9d057847f70cc7ff21c317a629b697cc8b173f))

## [0.8.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.7.0...garmin-mcp-app-v0.8.0) (2026-10-04)


### Features

* host-aware Ask labels (Ask Claude / Ask ChatGPT) ([37b6cb0](https://github.com/chenhunghan/garmin-mcp-app/commit/37b6cb0567248423a826e6d0c769eebc0d10caa7))
* install the ChatGPT plugin from the repo name, no git ref ([37b6cb0](https://github.com/chenhunghan/garmin-mcp-app/commit/37b6cb0567248423a826e6d0c769eebc0d10caa7))
* name the app Run Coach, with a Garmin trademark disclaimer ([37b6cb0](https://github.com/chenhunghan/garmin-mcp-app/commit/37b6cb0567248423a826e6d0c769eebc0d10caa7))
* run as a ChatGPT desktop plugin from the same server and UI ([37b6cb0](https://github.com/chenhunghan/garmin-mcp-app/commit/37b6cb0567248423a826e6d0c769eebc0d10caa7))
* run as a ChatGPT plugin named Coach, from the same server and UI ([#38](https://github.com/chenhunghan/garmin-mcp-app/issues/38)) ([37b6cb0](https://github.com/chenhunghan/garmin-mcp-app/commit/37b6cb0567248423a826e6d0c769eebc0d10caa7))


### Bug Fixes

* composer icon that stays visible in ChatGPT's dark theme ([37b6cb0](https://github.com/chenhunghan/garmin-mcp-app/commit/37b6cb0567248423a826e6d0c769eebc0d10caa7))

## [0.7.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.6.0...garmin-mcp-app-v0.7.0) (2026-10-04)


### Features

* ask Claude from the app, shared stat tiles and status colors ([#29](https://github.com/chenhunghan/garmin-mcp-app/issues/29)) ([3915fcf](https://github.com/chenhunghan/garmin-mcp-app/commit/3915fcff787687fea8f86ed375cfb256001ce7b4))
* daily briefing with readiness, baselines and Ask Claude ([#31](https://github.com/chenhunghan/garmin-mcp-app/issues/31)) ([8928e7e](https://github.com/chenhunghan/garmin-mcp-app/commit/8928e7e0a674d53847f6d55c93fea695a24dc227))
* demo mode with a fictional runner for screenshots ([#35](https://github.com/chenhunghan/garmin-mcp-app/issues/35)) ([e5ea11d](https://github.com/chenhunghan/garmin-mcp-app/commit/e5ea11d5287cbe978d0f4b15a22cbba99a3ffa4f))
* performance dashboard with long-range metric series ([56da276](https://github.com/chenhunghan/garmin-mcp-app/commit/56da2768b7f21df6b3567a98ff043121610a5692))
* performance dashboard with long-range metric series ([#33](https://github.com/chenhunghan/garmin-mcp-app/issues/33)) ([56da276](https://github.com/chenhunghan/garmin-mcp-app/commit/56da2768b7f21df6b3567a98ff043121610a5692))
* weekly training plan with structured workouts and a week view ([#32](https://github.com/chenhunghan/garmin-mcp-app/issues/32)) ([693fb97](https://github.com/chenhunghan/garmin-mcp-app/commit/693fb9756027cd8b706217d151c71edf6a4dfa98))


### Bug Fixes

* dashboard compares the current level with the period average ([56da276](https://github.com/chenhunghan/garmin-mcp-app/commit/56da2768b7f21df6b3567a98ff043121610a5692))
* run planner readiness and training status, smoother weekly trends ([#36](https://github.com/chenhunghan/garmin-mcp-app/issues/36)) ([1a6dba9](https://github.com/chenhunghan/garmin-mcp-app/commit/1a6dba96ae3665078253ff5b8237acfd7c7e8e0b))

## [0.6.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.5.1...garmin-mcp-app-v0.6.0) (2026-10-04)


### Features

* 30 new Garmin endpoints, live API check, and offline tests ([#23](https://github.com/chenhunghan/garmin-mcp-app/issues/23)) ([954819e](https://github.com/chenhunghan/garmin-mcp-app/commit/954819edf1a84dbc45a7e570ab3f7d0f13a897c2))
* add MCP tools for the new Garmin endpoints ([954819e](https://github.com/chenhunghan/garmin-mcp-app/commit/954819edf1a84dbc45a7e570ab3f7d0f13a897c2))
* charts follow the request, per-km splits table, workouts view ([#26](https://github.com/chenhunghan/garmin-mcp-app/issues/26)) ([2fae00b](https://github.com/chenhunghan/garmin-mcp-app/commit/2fae00bc610b56a9e03d0f5cd30401a2a034c8e1))
* charts show what Claude asked for, and no more empty panels ([2fae00b](https://github.com/chenhunghan/garmin-mcp-app/commit/2fae00bc610b56a9e03d0f5cd30401a2a034c8e1))
* **garmin-connect:** add 30 read-only endpoints and fix last-used device ([954819e](https://github.com/chenhunghan/garmin-mcp-app/commit/954819edf1a84dbc45a7e570ab3f7d0f13a897c2))
* per-km splits table for single-lap runs ([2fae00b](https://github.com/chenhunghan/garmin-mcp-app/commit/2fae00bc610b56a9e03d0f5cd30401a2a034c8e1))
* sleep, stress and heart rate accept a date range in one call ([2fae00b](https://github.com/chenhunghan/garmin-mcp-app/commit/2fae00bc610b56a9e03d0f5cd30401a2a034c8e1))
* workouts view, and find workouts by name ([2fae00b](https://github.com/chenhunghan/garmin-mcp-app/commit/2fae00bc610b56a9e03d0f5cd30401a2a034c8e1))


### Bug Fixes

* compute training context date windows in UTC ([954819e](https://github.com/chenhunghan/garmin-mcp-app/commit/954819edf1a84dbc45a7e570ab3f7d0f13a897c2))
* **deps:** bump the npm_and_yarn group across 1 directory with 10 updates ([#25](https://github.com/chenhunghan/garmin-mcp-app/issues/25)) ([fbe2321](https://github.com/chenhunghan/garmin-mcp-app/commit/fbe2321cc69426f767cec96005b95ea155e28241))
* use local calendar dates in charts ([2fae00b](https://github.com/chenhunghan/garmin-mcp-app/commit/2fae00bc610b56a9e03d0f5cd30401a2a034c8e1))

## [0.5.1](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.5.0...garmin-mcp-app-v0.5.1) (2026-10-04)


### Bug Fixes

* **deps:** bump fast-uri, vite, hono and other dependencies ([#14](https://github.com/chenhunghan/garmin-mcp-app/issues/14)) ([1fc3d87](https://github.com/chenhunghan/garmin-mcp-app/commit/1fc3d8705b9b8445c2e80f352c60f9dd1292fb34))

## [0.5.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.4.0...garmin-mcp-app-v0.5.0) (2026-10-04)


### Features

* add run planner with training context analysis and workout creation ([e2d7dbe](https://github.com/chenhunghan/garmin-mcp-app/commit/e2d7dbe11889768810c3becfc0bcf66ebddaff20))


### Bug Fixes

* accept numeric workout and activity IDs ([#19](https://github.com/chenhunghan/garmin-mcp-app/issues/19)) ([ef03afd](https://github.com/chenhunghan/garmin-mcp-app/commit/ef03afdc1ab218ceda730b4ecaa6b53c0f505a60))
* **garmin-connect:** follow SSO redirects so MFA login works ([76e0a30](https://github.com/chenhunghan/garmin-mcp-app/commit/76e0a30bec29e271dcf12727a407465fc9bf70ba)), closes [#16](https://github.com/chenhunghan/garmin-mcp-app/issues/16)
* MFA login, plaintext password in logs, and opaque fetch errors ([#18](https://github.com/chenhunghan/garmin-mcp-app/issues/18)) ([76e0a30](https://github.com/chenhunghan/garmin-mcp-app/commit/76e0a30bec29e271dcf12727a407465fc9bf70ba))
* never send the Garmin password in plaintext tool arguments ([76e0a30](https://github.com/chenhunghan/garmin-mcp-app/commit/76e0a30bec29e271dcf12727a407465fc9bf70ba)), closes [#15](https://github.com/chenhunghan/garmin-mcp-app/issues/15)
* show real error messages instead of JSON parse errors ([76e0a30](https://github.com/chenhunghan/garmin-mcp-app/commit/76e0a30bec29e271dcf12727a407465fc9bf70ba)), closes [#17](https://github.com/chenhunghan/garmin-mcp-app/issues/17)

## [0.4.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.3.0...garmin-mcp-app-v0.4.0) (2026-02-21)


### Features

* add HR zones, stress, and splits charts; update data fetching methods ([8901c1f](https://github.com/chenhunghan/garmin-mcp-app/commit/8901c1f05adbb449b7d1dbea4b2641734743e37c))

## [0.3.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.2.0...garmin-mcp-app-v0.3.0) (2026-02-21)


### Features

* add race predictions and training charts, enhance sleep chart ([c32e41e](https://github.com/chenhunghan/garmin-mcp-app/commit/c32e41edfee70d6381da6f20a2ed1cb7ba93ccbc))


### Bug Fixes

* enhance JSON-RPC message handling to prevent parsing errors ([819867d](https://github.com/chenhunghan/garmin-mcp-app/commit/819867d5d8e353568567ca4daf6a3fb87341b423))
* enhance VO2 Max data transformation for improved accuracy and flexibility ([566cae1](https://github.com/chenhunghan/garmin-mcp-app/commit/566cae1206a9f70023b5395697b3b77f49d694d0))
* improve HRV value selection logic for better data accuracy ([2de375e](https://github.com/chenhunghan/garmin-mcp-app/commit/2de375e115a37ded65849e5b62fbb437901273dd))
* replace ResponsiveContainer with custom size measurement to avoid layout warnings ([ef1a5b0](https://github.com/chenhunghan/garmin-mcp-app/commit/ef1a5b03ecca362d8d9fa1adea5e810e8901a88f))
* set minWidth and minHeight for ResponsiveContainer to prevent layout issues ([7a2885d](https://github.com/chenhunghan/garmin-mcp-app/commit/7a2885d8e5d558af835607e15b780654871565fc))

## [0.2.0](https://github.com/chenhunghan/garmin-mcp-app/compare/garmin-mcp-app-v0.1.0...garmin-mcp-app-v0.2.0) (2026-02-21)


### Features

* add ActivitiesChart component to display activity data ([0124139](https://github.com/chenhunghan/garmin-mcp-app/commit/0124139a04b4dc9056404ae5d47ba51d4a0a07dc))
* add dark mode guidelines and best practices for UI components ([076f817](https://github.com/chenhunghan/garmin-mcp-app/commit/076f817e817efbe06c738bcf6518e134f63ae15a))
* add logout ([d30e982](https://github.com/chenhunghan/garmin-mcp-app/commit/d30e982c251936de21eae4e5b4848babc532b20e))
* add new Garmin Connect metrics and tools ([418326c](https://github.com/chenhunghan/garmin-mcp-app/commit/418326c161cac9a374e6aa4d3ed40bbbdd1b12fb))
* add overflow clipping to body for improved layout control ([f83c58c](https://github.com/chenhunghan/garmin-mcp-app/commit/f83c58c650e5d90488d4e39517f51f402105ff40))
* add shadcn chart ([2e3126c](https://github.com/chenhunghan/garmin-mcp-app/commit/2e3126ca1a479fecfb1c12debc74f9430abfc148))
* add steps data visualization with Recharts ComposedChart ([#2](https://github.com/chenhunghan/garmin-mcp-app/issues/2)) ([027daf1](https://github.com/chenhunghan/garmin-mcp-app/commit/027daf1c34c4167a6aff324f6e1c350042718df6))
* add workout management tools and API endpoints for Garmin Connect ([fc8680f](https://github.com/chenhunghan/garmin-mcp-app/commit/fc8680ffed23e78f1aa47050132a777aeb313c3e))
* block data tools until user completes login in MCP App UI ([#3](https://github.com/chenhunghan/garmin-mcp-app/issues/3)) ([c43d33e](https://github.com/chenhunghan/garmin-mcp-app/commit/c43d33ebcc9c6fc6aec20cfa8a47febb09838842))
* enhance card component integration and update theme variables for seamless embedding ([424eff4](https://github.com/chenhunghan/garmin-mcp-app/commit/424eff45c057f7e53719a36db879a8aa70d70f81))
* implement flattenAppHtml plugin to move app.html after build ([118e488](https://github.com/chenhunghan/garmin-mcp-app/commit/118e4882fd7a89e61c0073a8b9b07ed6e58a147e))
* implement view routing for charts and add support for new chart integration ([f131eaf](https://github.com/chenhunghan/garmin-mcp-app/commit/f131eafd2198ec628cacf5f809e3358fd36a355b))
* improve step charts ([74a5858](https://github.com/chenhunghan/garmin-mcp-app/commit/74a5858d13197452be2b7641242515ea8b129d11))
* improve tooltip styling for better readability and layout ([defdf94](https://github.com/chenhunghan/garmin-mcp-app/commit/defdf94ae5151173be0a63f455e4a0c1487043b5))
* integrate host theme styles and update chart component structure ([41cdc6a](https://github.com/chenhunghan/garmin-mcp-app/commit/41cdc6aed1f6787291541dcfe2d3c1ae17466c02))
* refactor Select component to improve accessibility and usability ([8bf165d](https://github.com/chenhunghan/garmin-mcp-app/commit/8bf165d260118d6b1f4e7a6fb92487b25001e2e8))
* trigger login screen when auth failed with garmin api ([0ef5a5f](https://github.com/chenhunghan/garmin-mcp-app/commit/0ef5a5fb661e6e8ce0252159987bb35e614193ac))
* update color variables for aerobic and anaerobic activities ([fa4d930](https://github.com/chenhunghan/garmin-mcp-app/commit/fa4d93099c8be774da4e00b6ca67dc20f83525da))
* update import maps and CSP settings for React and Recharts integration ([74c6908](https://github.com/chenhunghan/garmin-mcp-app/commit/74c69082f6869e5865c566d880a5ef40c4b5e1b3))


### Bug Fixes

* add prepare script for automatic prek hook install ([2e86503](https://github.com/chenhunghan/garmin-mcp-app/commit/2e86503be44381ee5d931c9377313b327c4ff11a))
* allow vitest to pass with no tests ([89503ac](https://github.com/chenhunghan/garmin-mcp-app/commit/89503ac4a1d15ccaca6cf031ca214a04132ebe07))
* chunk 30d steps requests to stay within Garmin 28-day API limit ([de7b0ad](https://github.com/chenhunghan/garmin-mcp-app/commit/de7b0add2027a0372ca0248d7bba30e7c3801cb7))
* make garmin-check-auth tool visible to model ([0412221](https://github.com/chenhunghan/garmin-mcp-app/commit/04122216b6906f6a197dbe0a7561f9f79e6be736))
* make garmin-logout tool visible to model ([802478c](https://github.com/chenhunghan/garmin-mcp-app/commit/802478c9d4b690b90a0f27a6f17dac84d12af1c3))
* make prepare script tolerate core.hooksPath ([500e2c2](https://github.com/chenhunghan/garmin-mcp-app/commit/500e2c27be644eb92ce060a2ce634b3cf4c64f12))
* update API endpoints for user profile and data retrieval ([193f882](https://github.com/chenhunghan/garmin-mcp-app/commit/193f882e01be91aa303a7e9543de7881067c3602))
* update API request URL to include proxy path ([ba0c579](https://github.com/chenhunghan/garmin-mcp-app/commit/ba0c57968092de82bc481d7509889b40778bb904))
