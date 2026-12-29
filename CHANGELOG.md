# Changelog

All notable changes to this project will be documented in this file. See [commit-and-tag-version](https://github.com/absolute-version/commit-and-tag-version) for commit guidelines.

## [3.1.0](https://github.com/kevin9foong/canopy_app/compare/v3.0.2...v3.1.0) (2026-12-29)

### Features

* **tasks:** choose the model and effort of a task ([#279](https://github.com/kevin9foong/canopy_app/issues/279)) ([6b80e62](https://github.com/kevin9foong/canopy_app/commit/6b80e62f834b732c2723490f13a9700d88013e2b))
* **terminal:** show and go to your previous prompt from the pane ([#280](https://github.com/kevin9foong/canopy_app/issues/280)) ([e2eafed](https://github.com/kevin9foong/canopy_app/commit/e2eafedbb1542f1d7883a0e34bb4a71d6e99ff40))

### Bug Fixes

* **tasks:** resume completed agent conversations in their original panes after restart ([#283](https://github.com/kevin9foong/canopy_app/issues/283)) ([0fa2e17](https://github.com/kevin9foong/canopy_app/commit/0fa2e174acbb8537bea09b2c4c9e7ccd4f6bb6cf))
* **terminal:** preview images pasted into Codex on macOS ([#282](https://github.com/kevin9foong/canopy_app/issues/282)) ([0c2b7a6](https://github.com/kevin9foong/canopy_app/commit/0c2b7a64c0c17c9b9e39ec5d7c714529980b05c6))

## [3.0.2](https://github.com/kevin9foong/canopy_app/compare/v3.0.1...v3.0.2) (2026-12-28)

### Bug Fixes

* **tasks:** clarify how to reopen a recovered task draft ([#277](https://github.com/kevin9foong/canopy_app/issues/277)) ([fc33ade](https://github.com/kevin9foong/canopy_app/commit/fc33ade5c2aca91f7fb0b1d50fa180371f8dac10))

## [3.0.1](https://github.com/kevin9foong/canopy_app/compare/v3.0.0...v3.0.1) (2026-12-28)

### Bug Fixes

* **tasks:** avoid passing another session’s reply to the next task ([#267](https://github.com/kevin9foong/canopy_app/issues/267)) ([fabcab9](https://github.com/kevin9foong/canopy_app/commit/fabcab910f5aec925206352502a9f7936b7e5629))
* **tasks:** include tasks waiting for an answer in Stop all ([#268](https://github.com/kevin9foong/canopy_app/issues/268)) ([a130705](https://github.com/kevin9foong/canopy_app/commit/a130705080336cec61642cf3cc7de5a97e0758f7))
* **tasks:** resume an agent session in only one terminal ([#269](https://github.com/kevin9foong/canopy_app/issues/269)) ([aee1c09](https://github.com/kevin9foong/canopy_app/commit/aee1c09fa69bfa014a5cdf37166e01857ce5b1bb))
* **tasks:** show newer results when a task switches between an agent and a command ([#270](https://github.com/kevin9foong/canopy_app/issues/270)) ([37ccf4a](https://github.com/kevin9foong/canopy_app/commit/37ccf4aa2081671efcc523a3534b22f393a16d16))

## [3.0.0](https://github.com/kevin9foong/canopy_app/compare/v2.1.0...v3.0.0) (2026-12-28)

### ⚠ BREAKING CHANGES

* **release:** add local Mac builds and drop Intel Mac support ([#266](https://github.com/kevin9foong/canopy_app/issues/266))

### Features

* make terminals, Preview and chains of tasks easier to use ([#255](https://github.com/kevin9foong/canopy_app/issues/255)) ([50e2105](https://github.com/kevin9foong/canopy_app/commit/50e2105a97b7e89ac206e93897060e35d52bc394)), closes [#237](https://github.com/kevin9foong/canopy_app/issues/237), references [#197](https://github.com/kevin9foong/canopy_app/issues/197) [#199](https://github.com/kevin9foong/canopy_app/issues/199) [#202](https://github.com/kevin9foong/canopy_app/issues/202) [#203](https://github.com/kevin9foong/canopy_app/issues/203) [#204](https://github.com/kevin9foong/canopy_app/issues/204) [#205](https://github.com/kevin9foong/canopy_app/issues/205) [#206](https://github.com/kevin9foong/canopy_app/issues/206) [#207](https://github.com/kevin9foong/canopy_app/issues/207) [#208](https://github.com/kevin9foong/canopy_app/issues/208) [#209](https://github.com/kevin9foong/canopy_app/issues/209) [#213](https://github.com/kevin9foong/canopy_app/issues/213) [#218](https://github.com/kevin9foong/canopy_app/issues/218) [#227](https://github.com/kevin9foong/canopy_app/issues/227) [#228](https://github.com/kevin9foong/canopy_app/issues/228) [#233](https://github.com/kevin9foong/canopy_app/issues/233) [#234](https://github.com/kevin9foong/canopy_app/issues/234) [#235](https://github.com/kevin9foong/canopy_app/issues/235) [#236](https://github.com/kevin9foong/canopy_app/issues/236) [#240](https://github.com/kevin9foong/canopy_app/issues/240) [#242](https://github.com/kevin9foong/canopy_app/issues/242) [#251](https://github.com/kevin9foong/canopy_app/issues/251) [#196](https://github.com/kevin9foong/canopy_app/issues/196) [#215](https://github.com/kevin9foong/canopy_app/issues/215) [#217](https://github.com/kevin9foong/canopy_app/issues/217) [#222](https://github.com/kevin9foong/canopy_app/issues/222) [#226](https://github.com/kevin9foong/canopy_app/issues/226) [#241](https://github.com/kevin9foong/canopy_app/issues/241) [#252](https://github.com/kevin9foong/canopy_app/issues/252) [#183](https://github.com/kevin9foong/canopy_app/issues/183) [#201](https://github.com/kevin9foong/canopy_app/issues/201) [#210](https://github.com/kevin9foong/canopy_app/issues/210) [#220](https://github.com/kevin9foong/canopy_app/issues/220) [#225](https://github.com/kevin9foong/canopy_app/issues/225) [#229](https://github.com/kevin9foong/canopy_app/issues/229) [#230](https://github.com/kevin9foong/canopy_app/issues/230) [#239](https://github.com/kevin9foong/canopy_app/issues/239) [#244](https://github.com/kevin9foong/canopy_app/issues/244) [#250](https://github.com/kevin9foong/canopy_app/issues/250) [#198](https://github.com/kevin9foong/canopy_app/issues/198) [#200](https://github.com/kevin9foong/canopy_app/issues/200) [#216](https://github.com/kevin9foong/canopy_app/issues/216) [#219](https://github.com/kevin9foong/canopy_app/issues/219) [#221](https://github.com/kevin9foong/canopy_app/issues/221) [#223](https://github.com/kevin9foong/canopy_app/issues/223) [#224](https://github.com/kevin9foong/canopy_app/issues/224) [#232](https://github.com/kevin9foong/canopy_app/issues/232) [#238](https://github.com/kevin9foong/canopy_app/issues/238) [#231](https://github.com/kevin9foong/canopy_app/issues/231)
* **projects:** name the way to projects, and make one from its folder ([#198](https://github.com/kevin9foong/canopy_app/issues/198)) ([5d2eb50](https://github.com/kevin9foong/canopy_app/commit/5d2eb508a2ea57a0b9f998424c3d226a17a76e9f))
* **release:** add local Mac builds and drop Intel Mac support ([#266](https://github.com/kevin9foong/canopy_app/issues/266)) ([85689af](https://github.com/kevin9foong/canopy_app/commit/85689af52012816852ac4575ce790267167fcbc6))
* **tasks:** choose what a task passes on, and whether the next one uses it ([#264](https://github.com/kevin9foong/canopy_app/issues/264)) ([a4b20ba](https://github.com/kevin9foong/canopy_app/commit/a4b20baf9eeda8808c23e9a48e4f13e16fcf406e)), references [#258](https://github.com/kevin9foong/canopy_app/issues/258) [#262](https://github.com/kevin9foong/canopy_app/issues/262) [#255](https://github.com/kevin9foong/canopy_app/issues/255)
* **tasks:** run tasks in terminals you can steer, and start them after any terminal ([#187](https://github.com/kevin9foong/canopy_app/issues/187)) ([dd60eac](https://github.com/kevin9foong/canopy_app/commit/dd60eac99dbf2e200ae6d46ca286c76f95359df1)), references [#258](https://github.com/kevin9foong/canopy_app/issues/258)
* **tasks:** say which earlier result a task used, not that it is out of date ([#259](https://github.com/kevin9foong/canopy_app/issues/259)) ([b1aa788](https://github.com/kevin9foong/canopy_app/commit/b1aa788a6469b785b640a0bb73fba6860007c9ac)), references [#258](https://github.com/kevin9foong/canopy_app/issues/258)
* **tasks:** show the chosen tasks in blue in the task form ([#271](https://github.com/kevin9foong/canopy_app/issues/271)) ([28cec2e](https://github.com/kevin9foong/canopy_app/commit/28cec2e84b2f8a101d7ffa81afc1fa6c546841d4))
* **terminal:** show the way back to the newest output ([#253](https://github.com/kevin9foong/canopy_app/issues/253)) ([fa4bfe5](https://github.com/kevin9foong/canopy_app/commit/fa4bfe52da641471933deb1dd83fa80046d74ba9))

### Bug Fixes

* **release:** accept GitHub asset URLs for the Windows installer ([#274](https://github.com/kevin9foong/canopy_app/issues/274)) ([99c35ca](https://github.com/kevin9foong/canopy_app/commit/99c35ca39effbff07dd305ed93942eed0c556b2d))
* **session:** build on Windows again ([#265](https://github.com/kevin9foong/canopy_app/issues/265)) ([60cc9c7](https://github.com/kevin9foong/canopy_app/commit/60cc9c71f0ebb00abf3e53895978e9c1575b86a1)), references [#187](https://github.com/kevin9foong/canopy_app/issues/187)
* **sidebar:** open a tab only from the plus of a folder ([#254](https://github.com/kevin9foong/canopy_app/issues/254)) ([8368376](https://github.com/kevin9foong/canopy_app/commit/8368376326d7fed06eccf9e0c3cc5b83a2cada56))
* **tasks:** keep the queue when Canopy closes before it runs ([#247](https://github.com/kevin9foong/canopy_app/issues/247)) ([c7af9b1](https://github.com/kevin9foong/canopy_app/commit/c7af9b14df1ab1fc8aaf64fa6409600074058674))
* **tasks:** make the note about a running task's edit stand out ([#257](https://github.com/kevin9foong/canopy_app/issues/257)) ([5f51133](https://github.com/kevin9foong/canopy_app/commit/5f511338b12c28c97bc3f08e7d56e1f3f3c27549))
* **terminal:** open images that Codex links in Preview ([#263](https://github.com/kevin9foong/canopy_app/issues/263)) ([4730f1b](https://github.com/kevin9foong/canopy_app/commit/4730f1bfe49f9848796e9e5c583a9f09329850d5))

## [3.0.0-rc.1](https://github.com/kevin9foong/canopy_app/compare/v2.1.0...v3.0.0-rc.1) (2026-12-28)

### ⚠ BREAKING CHANGES

* **release:** add local Mac builds and drop Intel Mac support ([#266](https://github.com/kevin9foong/canopy_app/issues/266))

### Features

* make terminals, Preview and chains of tasks easier to use ([#255](https://github.com/kevin9foong/canopy_app/issues/255)) ([50e2105](https://github.com/kevin9foong/canopy_app/commit/50e2105a97b7e89ac206e93897060e35d52bc394)), closes [#237](https://github.com/kevin9foong/canopy_app/issues/237), references [#197](https://github.com/kevin9foong/canopy_app/issues/197) [#199](https://github.com/kevin9foong/canopy_app/issues/199) [#202](https://github.com/kevin9foong/canopy_app/issues/202) [#203](https://github.com/kevin9foong/canopy_app/issues/203) [#204](https://github.com/kevin9foong/canopy_app/issues/204) [#205](https://github.com/kevin9foong/canopy_app/issues/205) [#206](https://github.com/kevin9foong/canopy_app/issues/206) [#207](https://github.com/kevin9foong/canopy_app/issues/207) [#208](https://github.com/kevin9foong/canopy_app/issues/208) [#209](https://github.com/kevin9foong/canopy_app/issues/209) [#213](https://github.com/kevin9foong/canopy_app/issues/213) [#218](https://github.com/kevin9foong/canopy_app/issues/218) [#227](https://github.com/kevin9foong/canopy_app/issues/227) [#228](https://github.com/kevin9foong/canopy_app/issues/228) [#233](https://github.com/kevin9foong/canopy_app/issues/233) [#234](https://github.com/kevin9foong/canopy_app/issues/234) [#235](https://github.com/kevin9foong/canopy_app/issues/235) [#236](https://github.com/kevin9foong/canopy_app/issues/236) [#240](https://github.com/kevin9foong/canopy_app/issues/240) [#242](https://github.com/kevin9foong/canopy_app/issues/242) [#251](https://github.com/kevin9foong/canopy_app/issues/251) [#196](https://github.com/kevin9foong/canopy_app/issues/196) [#215](https://github.com/kevin9foong/canopy_app/issues/215) [#217](https://github.com/kevin9foong/canopy_app/issues/217) [#222](https://github.com/kevin9foong/canopy_app/issues/222) [#226](https://github.com/kevin9foong/canopy_app/issues/226) [#241](https://github.com/kevin9foong/canopy_app/issues/241) [#252](https://github.com/kevin9foong/canopy_app/issues/252) [#183](https://github.com/kevin9foong/canopy_app/issues/183) [#201](https://github.com/kevin9foong/canopy_app/issues/201) [#210](https://github.com/kevin9foong/canopy_app/issues/210) [#220](https://github.com/kevin9foong/canopy_app/issues/220) [#225](https://github.com/kevin9foong/canopy_app/issues/225) [#229](https://github.com/kevin9foong/canopy_app/issues/229) [#230](https://github.com/kevin9foong/canopy_app/issues/230) [#239](https://github.com/kevin9foong/canopy_app/issues/239) [#244](https://github.com/kevin9foong/canopy_app/issues/244) [#250](https://github.com/kevin9foong/canopy_app/issues/250) [#198](https://github.com/kevin9foong/canopy_app/issues/198) [#200](https://github.com/kevin9foong/canopy_app/issues/200) [#216](https://github.com/kevin9foong/canopy_app/issues/216) [#219](https://github.com/kevin9foong/canopy_app/issues/219) [#221](https://github.com/kevin9foong/canopy_app/issues/221) [#223](https://github.com/kevin9foong/canopy_app/issues/223) [#224](https://github.com/kevin9foong/canopy_app/issues/224) [#232](https://github.com/kevin9foong/canopy_app/issues/232) [#238](https://github.com/kevin9foong/canopy_app/issues/238) [#231](https://github.com/kevin9foong/canopy_app/issues/231)
* **projects:** name the way to projects, and make one from its folder ([#198](https://github.com/kevin9foong/canopy_app/issues/198)) ([5d2eb50](https://github.com/kevin9foong/canopy_app/commit/5d2eb508a2ea57a0b9f998424c3d226a17a76e9f))
* **release:** add local Mac builds and drop Intel Mac support ([#266](https://github.com/kevin9foong/canopy_app/issues/266)) ([85689af](https://github.com/kevin9foong/canopy_app/commit/85689af52012816852ac4575ce790267167fcbc6))
* **tasks:** choose what a task passes on, and whether the next one uses it ([#264](https://github.com/kevin9foong/canopy_app/issues/264)) ([a4b20ba](https://github.com/kevin9foong/canopy_app/commit/a4b20baf9eeda8808c23e9a48e4f13e16fcf406e)), references [#258](https://github.com/kevin9foong/canopy_app/issues/258) [#262](https://github.com/kevin9foong/canopy_app/issues/262) [#255](https://github.com/kevin9foong/canopy_app/issues/255)
* **tasks:** run tasks in terminals you can steer, and start them after any terminal ([#187](https://github.com/kevin9foong/canopy_app/issues/187)) ([dd60eac](https://github.com/kevin9foong/canopy_app/commit/dd60eac99dbf2e200ae6d46ca286c76f95359df1)), references [#258](https://github.com/kevin9foong/canopy_app/issues/258)
* **tasks:** say which earlier result a task used, not that it is out of date ([#259](https://github.com/kevin9foong/canopy_app/issues/259)) ([b1aa788](https://github.com/kevin9foong/canopy_app/commit/b1aa788a6469b785b640a0bb73fba6860007c9ac)), references [#258](https://github.com/kevin9foong/canopy_app/issues/258)
* **terminal:** show the way back to the newest output ([#253](https://github.com/kevin9foong/canopy_app/issues/253)) ([fa4bfe5](https://github.com/kevin9foong/canopy_app/commit/fa4bfe52da641471933deb1dd83fa80046d74ba9))

### Bug Fixes

* **session:** build on Windows again ([#265](https://github.com/kevin9foong/canopy_app/issues/265)) ([60cc9c7](https://github.com/kevin9foong/canopy_app/commit/60cc9c71f0ebb00abf3e53895978e9c1575b86a1)), references [#187](https://github.com/kevin9foong/canopy_app/issues/187)
* **sidebar:** open a tab only from the plus of a folder ([#254](https://github.com/kevin9foong/canopy_app/issues/254)) ([8368376](https://github.com/kevin9foong/canopy_app/commit/8368376326d7fed06eccf9e0c3cc5b83a2cada56))
* **tasks:** keep the queue when Canopy closes before it runs ([#247](https://github.com/kevin9foong/canopy_app/issues/247)) ([c7af9b1](https://github.com/kevin9foong/canopy_app/commit/c7af9b14df1ab1fc8aaf64fa6409600074058674))
* **tasks:** make the note about a running task's edit stand out ([#257](https://github.com/kevin9foong/canopy_app/issues/257)) ([5f51133](https://github.com/kevin9foong/canopy_app/commit/5f511338b12c28c97bc3f08e7d56e1f3f3c27549))
* **terminal:** open images that Codex links in Preview ([#263](https://github.com/kevin9foong/canopy_app/issues/263)) ([4730f1b](https://github.com/kevin9foong/canopy_app/commit/4730f1bfe49f9848796e9e5c583a9f09329850d5))

## [2.1.0](https://github.com/kevin9foong/canopy_app/compare/v2.0.0...v2.1.0) (2026-12-28)

### Features

* **folders:** complete a folder path while you type ([#194](https://github.com/kevin9foong/canopy_app/issues/194)) ([629e036](https://github.com/kevin9foong/canopy_app/commit/629e0368a3e18f36f72eac2b9dd3fb2c3abd25e2))
* **preview:** copy a document for Slack or Notion ([#170](https://github.com/kevin9foong/canopy_app/issues/170)) ([8557c37](https://github.com/kevin9foong/canopy_app/commit/8557c37b5e32ea374798520e2a2b8f290d4c854b))
* **sidebar:** resize the sidebar and the task panel ([#177](https://github.com/kevin9foong/canopy_app/issues/177)) ([72b3b90](https://github.com/kevin9foong/canopy_app/commit/72b3b90c317e5c8cc291b81d948848d0b24108a3))
* **tabs:** show a sign while work goes on in a tab ([#214](https://github.com/kevin9foong/canopy_app/issues/214)) ([50aa4b3](https://github.com/kevin9foong/canopy_app/commit/50aa4b39518b42c3da6ccd203b6b201d87bf8f50)), references [#171](https://github.com/kevin9foong/canopy_app/issues/171)
* **tasks:** mark new results, and remove all done tasks at once ([#184](https://github.com/kevin9foong/canopy_app/issues/184)) ([339faef](https://github.com/kevin9foong/canopy_app/commit/339faefa602c298a992a110cbc8f7102e1a5beb3))
* **tasks:** paste images into a task and choose its folder ([#180](https://github.com/kevin9foong/canopy_app/issues/180)) ([fa24c1a](https://github.com/kevin9foong/canopy_app/commit/fa24c1a7920d2e790afee1c9d3ddf10c170004f6)), references [#186](https://github.com/kevin9foong/canopy_app/issues/186)
* **terminal:** draw an agent's diagrams in place ([#191](https://github.com/kevin9foong/canopy_app/issues/191)) ([a9cb7b0](https://github.com/kevin9foong/canopy_app/commit/a9cb7b0ceb446c6822f11f4d8636afa013718d42))
* **terminal:** open a link to a file in Preview ([#172](https://github.com/kevin9foong/canopy_app/issues/172)) ([af2b901](https://github.com/kevin9foong/canopy_app/commit/af2b901a84ef67ba7f4c25bcd2fb26484e1c2760))
* **terminal:** open a pasted image from its marker ([#188](https://github.com/kevin9foong/canopy_app/issues/188)) ([1de80b4](https://github.com/kevin9foong/canopy_app/commit/1de80b4afefb3378302af142809037ca3612be7c)), references [#1](https://github.com/kevin9foong/canopy_app/issues/1)
* **usage:** show the limits of single Claude and Codex models ([#211](https://github.com/kevin9foong/canopy_app/issues/211)) ([3858ac1](https://github.com/kevin9foong/canopy_app/commit/3858ac13cf59fae33b91ce8fc912e1ad80b33805))

### Bug Fixes

* **tabs:** mark a tab only when it is done or needs attention ([#171](https://github.com/kevin9foong/canopy_app/issues/171)) ([4bffa4c](https://github.com/kevin9foong/canopy_app/commit/4bffa4c06fd061e4c01d6ab22e8d0c6b9f9942d2))
* **tabs:** open a new tab in the project of the current tab ([#176](https://github.com/kevin9foong/canopy_app/issues/176)) ([066101b](https://github.com/kevin9foong/canopy_app/commit/066101b51298e0798cbadcece705248660746dbb))
* **tasks:** complete the prompt without a usable folder ([#192](https://github.com/kevin9foong/canopy_app/issues/192)) ([b5f1c9d](https://github.com/kevin9foong/canopy_app/commit/b5f1c9d86bc6914c8b3e325c82fc4f25b6ee6aa5))
* **tasks:** fill in the folder of a new task and name one that is missing ([#189](https://github.com/kevin9foong/canopy_app/issues/189)) ([4b79e52](https://github.com/kevin9foong/canopy_app/commit/4b79e5222c231265dc88edafd904907a87d1fb61))
* **tasks:** open the page without focus on the Terminal button ([#181](https://github.com/kevin9foong/canopy_app/issues/181)) ([e6e335e](https://github.com/kevin9foong/canopy_app/commit/e6e335e10d8bfa4a95b2d708a42f01ccffa39895))
* **tasks:** run Claude Code tasks in auto mode ([#179](https://github.com/kevin9foong/canopy_app/issues/179)) ([3d87000](https://github.com/kevin9foong/canopy_app/commit/3d87000e17d52fbec8199f1c1013963a2b754b47))
* **tasks:** stack tasks with no dependencies in one column ([#178](https://github.com/kevin9foong/canopy_app/issues/178)) ([41f0235](https://github.com/kevin9foong/canopy_app/commit/41f02357a4de4f7e7724fdaef66798e5adcf91f6))
* **terminal:** keep repeated characters when a terminal is reopened ([#182](https://github.com/kevin9foong/canopy_app/issues/182)) ([4179334](https://github.com/kevin9foong/canopy_app/commit/4179334d20836b5753e6b35ba5ed02665550c857))
* **terminal:** keep the screen of a program right when its pane changes size for a moment ([#174](https://github.com/kevin9foong/canopy_app/issues/174)) ([a141e29](https://github.com/kevin9foong/canopy_app/commit/a141e29c599efde5b9060c749f4d58dd49f31632))
* **terminal:** open a link that appears under or beside a resting pointer ([#193](https://github.com/kevin9foong/canopy_app/issues/193)) ([ad9151f](https://github.com/kevin9foong/canopy_app/commit/ad9151fb64fb05026d136bff5a46c3da7ef4555b))
* **terminal:** wait for the file of a pasted image ([#212](https://github.com/kevin9foong/canopy_app/issues/212)) ([1457ba4](https://github.com/kevin9foong/canopy_app/commit/1457ba4104543fbaa4296536badcffc6cef394a3))

## [2.0.0](https://github.com/kevin9foong/canopy_app/compare/v1.2.0...v2.0.0) (2026-12-27)

### ⚠ BREAKING CHANGES

* **tasks:** run agents as a flow on one page ([#151](https://github.com/kevin9foong/canopy_app/issues/151))

### Features

* **projects:** edit and delete projects, and choose their folders in Finder ([#149](https://github.com/kevin9foong/canopy_app/issues/149)) ([731d9f6](https://github.com/kevin9foong/canopy_app/commit/731d9f6a520a02d191eeee42f32f636f402d8da4))
* **sidebar:** close a tab with the cross on its row ([#152](https://github.com/kevin9foong/canopy_app/issues/152)) ([2ac0248](https://github.com/kevin9foong/canopy_app/commit/2ac0248ab087097250279b2eeae8ea4b5c2bd879)), references [#153](https://github.com/kevin9foong/canopy_app/issues/153) [#154](https://github.com/kevin9foong/canopy_app/issues/154) [#155](https://github.com/kevin9foong/canopy_app/issues/155)
* **sidebar:** list the tabs of a project under their folder ([#162](https://github.com/kevin9foong/canopy_app/issues/162)) ([1d0924b](https://github.com/kevin9foong/canopy_app/commit/1d0924b5dc0aebc4baca4765e48a0513caffe86e))
* **tabs:** go through the tabs with the keyboard and reorder them in the sidebar ([#163](https://github.com/kevin9foong/canopy_app/issues/163)) ([6a49505](https://github.com/kevin9foong/canopy_app/commit/6a49505d27a1874ac47cd3bbeb4e6e6847557fa9))
* **tasks:** run agents as a flow on one page ([#151](https://github.com/kevin9foong/canopy_app/issues/151)) ([70b93dd](https://github.com/kevin9foong/canopy_app/commit/70b93ddfe2ef5c68fb4a4bb04931af95c623185d))
* **tasks:** run Claude Code and Codex tasks on macOS ([#148](https://github.com/kevin9foong/canopy_app/issues/148)) ([f1e91af](https://github.com/kevin9foong/canopy_app/commit/f1e91afd932ba52aee6a5218f9b39d676c6cc550))

### Bug Fixes

* **projects:** take a tab whose shell does not report its folder ([#156](https://github.com/kevin9foong/canopy_app/issues/156)) ([84b4215](https://github.com/kevin9foong/canopy_app/commit/84b4215e2d774afed19901f67a537ea8a62ca824))
* **sidebar:** name the tabs below, not to the right, in the tab menu ([#160](https://github.com/kevin9foong/canopy_app/issues/160)) ([c4c81c7](https://github.com/kevin9foong/canopy_app/commit/c4c81c775dea9aa228f2d0173c28462ef46ca69b)), references [#165](https://github.com/kevin9foong/canopy_app/issues/165)
* **sidebar:** show each tab with the name and signs that the tab strip uses ([#168](https://github.com/kevin9foong/canopy_app/issues/168)) ([d673aaf](https://github.com/kevin9foong/canopy_app/commit/d673aafcabc4d6e77d3e6df5b7f10fcaf5b30158))
* **tabs:** name the tab that rang in the footer and go there first ([#157](https://github.com/kevin9foong/canopy_app/issues/157)) ([ab8486a](https://github.com/kevin9foong/canopy_app/commit/ab8486adba81759536232f53fd685a3a512998a5))
* **tabs:** say a bell once and count the tabs that rang ([#167](https://github.com/kevin9foong/canopy_app/issues/167)) ([346d482](https://github.com/kevin9foong/canopy_app/commit/346d482f98e60a70ad10d14939eac7e8844216c5))
* **window:** let Enter open a tab after the last one closes ([#158](https://github.com/kevin9foong/canopy_app/issues/158)) ([aabf515](https://github.com/kevin9foong/canopy_app/commit/aabf5155fc3f9a279fcc7f1cbbe9fc2f26071f8e))

## [1.2.0](https://github.com/kevin9foong/canopy_app/compare/v1.1.0...v1.2.0) (2026-12-27)

### Features

* **board:** show each task as a compact card that reads from its title down ([#145](https://github.com/kevin9foong/canopy_app/issues/145)) ([ed18754](https://github.com/kevin9foong/canopy_app/commit/ed18754643eb586cdf8a85abf1877532b5603267))
* **find:** add previous, next and close buttons, and keep the last search ([#85](https://github.com/kevin9foong/canopy_app/issues/85)) ([152ff6d](https://github.com/kevin9foong/canopy_app/commit/152ff6dbb180301434ed7d44f0f66fd3298fd921))
* **find:** ignore case until the search has a capital letter ([#104](https://github.com/kevin9foong/canopy_app/issues/104)) ([0f87d60](https://github.com/kevin9foong/canopy_app/commit/0f87d60f2ebb9663fb2fa1872ca2221b0592210f))
* **mac:** ask before Quit ends the running shells ([#59](https://github.com/kevin9foong/canopy_app/issues/59)) ([49710df](https://github.com/kevin9foong/canopy_app/commit/49710df4e1a2fd7d8c0e90eb595e08a324b700ce))
* **mac:** quit with no question when every shell is idle ([#66](https://github.com/kevin9foong/canopy_app/issues/66)) ([207e59e](https://github.com/kevin9foong/canopy_app/commit/207e59eade561cfb7718ed16beb60798e70061e9))
* **panes:** close a pane with no question when its shell is idle ([#65](https://github.com/kevin9foong/canopy_app/issues/65)) ([df969b0](https://github.com/kevin9foong/canopy_app/commit/df969b053a19c90e8e0f9fadf2958541334195ef))
* **panes:** resize and even out splits from the keyboard, and walk find matches with Cmd+G ([#82](https://github.com/kevin9foong/canopy_app/issues/82)) ([961092f](https://github.com/kevin9foong/canopy_app/commit/961092fc13a4c51445669125b8b5501c3ca88274))
* **preview:** open a linked document from a document ([#54](https://github.com/kevin9foong/canopy_app/issues/54)) ([2cca35f](https://github.com/kevin9foong/canopy_app/commit/2cca35fc949f79e378385aec8f87c6e15895e6db))
* **preview:** open Preview from the pane menu ([#117](https://github.com/kevin9foong/canopy_app/issues/117)) ([ab767bd](https://github.com/kevin9foong/canopy_app/commit/ab767bdd55254891baa7fc15eb798a2389e335a7))
* **preview:** show all that the last command printed ([#84](https://github.com/kevin9foong/canopy_app/issues/84)) ([7f536d4](https://github.com/kevin9foong/canopy_app/commit/7f536d44a27286e1c15075cd1086c2226d91c6b1))
* **preview:** show an agent's last reply as the agent wrote it ([#142](https://github.com/kevin9foong/canopy_app/issues/142)) ([ad6f96c](https://github.com/kevin9foong/canopy_app/commit/ad6f96c418da86edbf3401cae8cd33542563e4b3))
* **preview:** show the images that a Markdown document names ([#51](https://github.com/kevin9foong/canopy_app/issues/51)) ([f8feec9](https://github.com/kevin9foong/canopy_app/commit/f8feec989b88931df7d259011eb79a552b37aa91))
* **settings:** choose named colours for the terminal ([#99](https://github.com/kevin9foong/canopy_app/issues/99)) ([e6fb768](https://github.com/kevin9foong/canopy_app/commit/e6fb7681aee1c9736a94d96226a35ccdcd01426f))
* **settings:** choose the light and the dark colours together under Match system ([#137](https://github.com/kevin9foong/canopy_app/issues/137)) ([b5a20a5](https://github.com/kevin9foong/canopy_app/commit/b5a20a5e28a9d41307336b7fa06ff1bff99c607e))
* **settings:** choose the theme and the cursor from pictures, and the font from a list ([#76](https://github.com/kevin9foong/canopy_app/issues/76)) ([dea4e50](https://github.com/kevin9foong/canopy_app/commit/dea4e504e53d8ba583b94bafd09d1ea836fa1882))
* **settings:** show the on and off options as switches beside the other controls ([#138](https://github.com/kevin9foong/canopy_app/issues/138)) ([254c9d4](https://github.com/kevin9foong/canopy_app/commit/254c9d46addba277260611e68bb2326a4b71674b))
* **shortcuts:** close a whole tab with Option+Command+W ([#102](https://github.com/kevin9foong/canopy_app/issues/102)) ([bcf4dd2](https://github.com/kevin9foong/canopy_app/commit/bcf4dd278351275e4d92748024f4b848a5cef256))
* **sidebar:** give sidebar rows the menu, rename and close of a tab ([#105](https://github.com/kevin9foong/canopy_app/issues/105)) ([46e9f5e](https://github.com/kevin9foong/canopy_app/commit/46e9f5ecea104d7dc005b2c458f5c81f3b5b924f))
* **tabs:** add a tab menu that closes the other tabs or the tabs to the right ([#88](https://github.com/kevin9foong/canopy_app/issues/88)) ([02615f3](https://github.com/kevin9foong/canopy_app/commit/02615f3dd85bcd6941d6e9479a04336d61cba9cb))
* **tabs:** give a tab a name of your own ([#100](https://github.com/kevin9foong/canopy_app/issues/100)) ([50b9510](https://github.com/kevin9foong/canopy_app/commit/50b95107a0221d8191b093deb6f823114daa3fca))
* **tabs:** mark a tab whose program rang the bell, and ask for attention in the Dock ([#81](https://github.com/kevin9foong/canopy_app/issues/81)) ([ae0a596](https://github.com/kevin9foong/canopy_app/commit/ae0a596575433985764ebee9e0a5d5462d7a4519))
* **tabs:** name a tab by its folder when the shell reports no title ([#70](https://github.com/kevin9foong/canopy_app/issues/70)) ([9a63702](https://github.com/kevin9foong/canopy_app/commit/9a637025d9fb056c6099ea51a20bef0383020dde))
* **tabs:** reopen a closed tab with Command+Shift+T ([#98](https://github.com/kevin9foong/canopy_app/issues/98)) ([3faa5a6](https://github.com/kevin9foong/canopy_app/commit/3faa5a686f674b5bd11e11fc04455465dcd14af5))
* **terminal:** draw inline pictures with the pixels of a dense display ([#94](https://github.com/kevin9foong/canopy_app/issues/94)) ([b047a97](https://github.com/kevin9foong/canopy_app/commit/b047a97654a05f763ae464486861b6d1a94c9f0b))
* **terminal:** mark zsh prompts with no setup on macOS ([#68](https://github.com/kevin9foong/canopy_app/issues/68)) ([91c9678](https://github.com/kevin9foong/canopy_app/commit/91c9678c09163e30b204415187f2c397e3677262))
* **terminal:** show sixel images and iTerm2 inline images in a pane ([#80](https://github.com/kevin9foong/canopy_app/issues/80)) ([edf5b0e](https://github.com/kevin9foong/canopy_app/commit/edf5b0eb703013a629a76ec1064250ca3e7d0f63))
* **windows:** close the window with Shift+Command+W ([#119](https://github.com/kevin9foong/canopy_app/issues/119)) ([b0a89b6](https://github.com/kevin9foong/canopy_app/commit/b0a89b69867feb07f1541a943eff21470ec095af))

### Bug Fixes

* **dev:** open your own login shell from run-isolated on macOS ([#83](https://github.com/kevin9foong/canopy_app/issues/83)) ([1017362](https://github.com/kevin9foong/canopy_app/commit/10173625a92663fa14e71a5506e57a087600e5fa))
* **find:** keep Find and its match, and start at the newest one ([#127](https://github.com/kevin9foong/canopy_app/issues/127)) ([55183d0](https://github.com/kevin9foong/canopy_app/commit/55183d0da6a29fcfdba7d6ca8080625cd3ec8ea1))
* **find:** keep the order of text around a paste that waited for Find on Windows ([#140](https://github.com/kevin9foong/canopy_app/issues/140)) ([7aa7467](https://github.com/kevin9foong/canopy_app/commit/7aa7467fd788199ae276304b3b2a4d281bfcfd35))
* **find:** put the text typed right after Command+F into the Find field ([#135](https://github.com/kevin9foong/canopy_app/issues/135)) ([1287854](https://github.com/kevin9foong/canopy_app/commit/1287854fea4c08db5d6e65f8014c9375b0289bae))
* **images:** show the pictures that the current imgcat prints ([#108](https://github.com/kevin9foong/canopy_app/issues/108)) ([6f58dc5](https://github.com/kevin9foong/canopy_app/commit/6f58dc5a5421a82a8f67a41941f8ca0153221135))
* **interface:** call the footer's plus button New tab, and show it once ([#130](https://github.com/kevin9foong/canopy_app/issues/130)) ([1efdb54](https://github.com/kevin9foong/canopy_app/commit/1efdb54b4c242111bf6753329bdcac88b06ae450))
* **interface:** give controls one corner radius and floating boxes another ([#128](https://github.com/kevin9foong/canopy_app/issues/128)) ([c77dcb1](https://github.com/kevin9foong/canopy_app/commit/c77dcb1072a44f7218a24fd9239220a916e00d74))
* **interface:** give every dialog one fill and one line ([#132](https://github.com/kevin9foong/canopy_app/issues/132)) ([7f0c70c](https://github.com/kevin9foong/canopy_app/commit/7f0c70c17bd3947ea1d3edcfbf30105665d9bedd))
* **interface:** give the dialogs one title, primary button and header ([#123](https://github.com/kevin9foong/canopy_app/issues/123)) ([4e3edc2](https://github.com/kevin9foong/canopy_app/commit/4e3edc2b771ecaf6f60dce656c9750378c6d65a9))
* **interface:** give the window frame one look ([#122](https://github.com/kevin9foong/canopy_app/issues/122)) ([676385b](https://github.com/kevin9foong/canopy_app/commit/676385bd8bff7e3d7be8872f02e5ddb6769a8129))
* **interface:** name each command the same in the list, the menus and the messages ([#120](https://github.com/kevin9foong/canopy_app/issues/120)) ([ef1b421](https://github.com/kevin9foong/canopy_app/commit/ef1b421d050dd4ac6aef967a43368fae22a37cb4))
* **interface:** put dialog buttons at the right and drop repeated labels ([#106](https://github.com/kevin9foong/canopy_app/issues/106)) ([ab9933e](https://github.com/kevin9foong/canopy_app/commit/ab9933e5ca8cd488a2efd32cb797253943fbc031))
* **interface:** use one focus ring, one error colour and one press state ([#125](https://github.com/kevin9foong/canopy_app/issues/125)) ([59d409a](https://github.com/kevin9foong/canopy_app/commit/59d409a5727260fe7305200fa28b00f42362e1d2))
* **keys:** keep a letter key a letter and a shifted mark shifted ([#55](https://github.com/kevin9foong/canopy_app/issues/55)) ([4cd4147](https://github.com/kevin9foong/canopy_app/commit/4cd41479967ebf4a8265688f77586cddf8244118))
* **links:** open a link again when the pointer returns to the same cell ([#74](https://github.com/kevin9foong/canopy_app/issues/74)) ([9da01fd](https://github.com/kevin9foong/canopy_app/commit/9da01fdb3e132ba1ee89b9b209cf4ecaca09a595))
* **links:** open the address or the file that the text names ([#109](https://github.com/kevin9foong/canopy_app/issues/109)) ([d9931d7](https://github.com/kevin9foong/canopy_app/commit/d9931d7671796aa4a1ad50ee84a8612ec92a99ac))
* **mac:** name the button of an empty window as the tab strip does ([#53](https://github.com/kevin9foong/canopy_app/issues/53)) ([d9845d3](https://github.com/kevin9foong/canopy_app/commit/d9845d35e98c2e66e5d6e785a1168e81ecad4287))
* **menu:** open the pane menu above its button ([#103](https://github.com/kevin9foong/canopy_app/issues/103)) ([b75456a](https://github.com/kevin9foong/canopy_app/commit/b75456a3acf3bba43f45d72a8c52e498368fdb55))
* **menus:** give the keys back to the pane when Cmd+W closes a menu ([#93](https://github.com/kevin9foong/canopy_app/issues/93)) ([14eb511](https://github.com/kevin9foong/canopy_app/commit/14eb51179df803a925853a52ae9d21730d8eb296))
* **panes:** keep a key that is pressed while a tab in the background closes ([#73](https://github.com/kevin9foong/canopy_app/issues/73)) ([685bb2c](https://github.com/kevin9foong/canopy_app/commit/685bb2ce2fe0bf15598b423619d8d1d754bceb7d))
* **panes:** keep the keyboard in the pane you expect ([#112](https://github.com/kevin9foong/canopy_app/issues/112)) ([b1049f3](https://github.com/kevin9foong/canopy_app/commit/b1049f3a70475bc13d1f7eb17c2531a9b36a7068))
* **panes:** keep zoom with its tab and drop questions about panes that are gone ([#113](https://github.com/kevin9foong/canopy_app/issues/113)) ([b2e47c4](https://github.com/kevin9foong/canopy_app/commit/b2e47c44af6e680e883d270a4039e724f89815dd))
* **panes:** show the cursor outline in a pane that never had the keys ([#78](https://github.com/kevin9foong/canopy_app/issues/78)) ([f229793](https://github.com/kevin9foong/canopy_app/commit/f229793abfebe8389ccbadb82ef1a64b247d7985))
* **panes:** start a split shell at the size of its pane ([#64](https://github.com/kevin9foong/canopy_app/issues/64)) ([d0c803c](https://github.com/kevin9foong/canopy_app/commit/d0c803c77e4c1930a47ed67a5c7f648c4f8cd112))
* **panes:** stop a keyboard resize where a drag stops, and repeat it while the key is held ([#92](https://github.com/kevin9foong/canopy_app/issues/92)) ([9ed49e4](https://github.com/kevin9foong/canopy_app/commit/9ed49e448c85e8c58d49f6c312186af99d15a1dc))
* **paths:** quote a path with a wide space and keep a link whole at a fold ([#57](https://github.com/kevin9foong/canopy_app/issues/57)) ([16a8117](https://github.com/kevin9foong/canopy_app/commit/16a81173e9b0966c0c11fc5c589f90e8564cc818))
* **preview:** keep the keyboard in Preview after a link opens a document ([#114](https://github.com/kevin9foong/canopy_app/issues/114)) ([ae94d6d](https://github.com/kevin9foong/canopy_app/commit/ae94d6dc48812b2dd31b38c70a41627a7d151878))
* **preview:** keep the text of a previewed document exact ([#111](https://github.com/kevin9foong/canopy_app/issues/111)) ([3f19917](https://github.com/kevin9foong/canopy_app/commit/3f199171ad373b39fb9224241413a40eaa41378c))
* **preview:** leave the shell prompt out of a preview of the screen ([#61](https://github.com/kevin9foong/canopy_app/issues/61)) ([a3491ad](https://github.com/kevin9foong/canopy_app/commit/a3491adabc7faa8f030b02ac3ea8cb95aa98cd9d))
* **preview:** leave zsh's end mark out of the last command's output ([#91](https://github.com/kevin9foong/canopy_app/issues/91)) ([a8f9fa4](https://github.com/kevin9foong/canopy_app/commit/a8f9fa455d199cc3bebc7cc32c6c24c1c47b6a30))
* **preview:** open a path that starts with @, and keep lists and prose as they are ([#116](https://github.com/kevin9foong/canopy_app/issues/116)) ([be38ca7](https://github.com/kevin9foong/canopy_app/commit/be38ca7fc79e7b101c20b10ae717bc782ae08a2b))
* **preview:** refuse a network path in any spelling and bound what a document reads ([#56](https://github.com/kevin9foong/canopy_app/issues/56)) ([b8c0b26](https://github.com/kevin9foong/canopy_app/commit/b8c0b262910d98cdc5cedbc7fe7422cada80fc02))
* **preview:** show text that nests too deep as it was written in every engine ([#115](https://github.com/kevin9foong/canopy_app/issues/115)) ([93691f0](https://github.com/kevin9foong/canopy_app/commit/93691f0874be66f64b28cc05e1048f886f3d13a4))
* **preview:** show the screen when you scrolled back above the last output ([#87](https://github.com/kevin9foong/canopy_app/issues/87)) ([1173595](https://github.com/kevin9foong/canopy_app/commit/117359536690bbea121cd5b2a8614f4f0dda3a84))
* **preview:** show wide tables, small diagrams and damaged images as they are ([#110](https://github.com/kevin9foong/canopy_app/issues/110)) ([6d2fe19](https://github.com/kevin9foong/canopy_app/commit/6d2fe19fde1aaf57e50a4098f2bed6c481274512))
* **settings:** give the colour lists the height of the other fields in the Mac app ([#139](https://github.com/kevin9foong/canopy_app/issues/139)) ([429108f](https://github.com/kevin9foong/canopy_app/commit/429108f6beb3c7e387b7aec58a84ad50f2fac047))
* **settings:** keep each setting in Settings only, on Windows too ([#141](https://github.com/kevin9foong/canopy_app/issues/141)) ([4105801](https://github.com/kevin9foong/canopy_app/commit/4105801637ac21d18a3df53df80c6161a6213a89))
* **settings:** keep one theme, and close the usage panel before its pane ([#121](https://github.com/kevin9foong/canopy_app/issues/121)) ([8e956d3](https://github.com/kevin9foong/canopy_app/commit/8e956d3d9a52b3a309c8d49edb76712fe96d34c3))
* **settings:** size the Settings dialog to its list on macOS ([#63](https://github.com/kevin9foong/canopy_app/issues/63)) ([1fb1f49](https://github.com/kevin9foong/canopy_app/commit/1fb1f49ea85a4eec3ac26ed49dcdc22b45abf717))
* **sidebar:** show a tab's pane count as the tab strip does ([#143](https://github.com/kevin9foong/canopy_app/issues/143)) ([e9d1ed5](https://github.com/kevin9foong/canopy_app/commit/e9d1ed5e72a08cd724fedda93d42d40bfa5f8da2))
* **tabs:** bound the wait behind a stuck shell and keep reopened tabs in order ([#131](https://github.com/kevin9foong/canopy_app/issues/131)) ([6d8e16d](https://github.com/kevin9foong/canopy_app/commit/6d8e16dd161084fe14cec39f62adfd1e45209b0c))
* **tabs:** do not mark the prompt of a shell with no input as new output ([#60](https://github.com/kevin9foong/canopy_app/issues/60)) ([f414ed6](https://github.com/kevin9foong/canopy_app/commit/f414ed663aa61b52971e1019f493f183ba42ddca))
* **tabs:** keep a pane's scroll position and selection during a visit to another tab ([#75](https://github.com/kevin9foong/canopy_app/issues/75)) ([f193d3b](https://github.com/kevin9foong/canopy_app/commit/f193d3bdfa5b3c547f8f7d041a2010c533c93439))
* **tabs:** keep saving the workspace after a tab name that ends in a joiner ([#101](https://github.com/kevin9foong/canopy_app/issues/101)) ([d1e6c33](https://github.com/kevin9foong/canopy_app/commit/d1e6c33221adad1babeaf7f0ff852743b76cca7f))
* **tabs:** keep tab names whole in a full strip and fade the edge that hides tabs ([#144](https://github.com/kevin9foong/canopy_app/issues/144)) ([1b755d2](https://github.com/kevin9foong/canopy_app/commit/1b755d242f3a6a57ed5e5e034c7e34f16c7db6f2))
* **tabs:** keep tabs, panes and windows as they were after a close, a move and a relaunch ([#124](https://github.com/kevin9foong/canopy_app/issues/124)) ([a589e45](https://github.com/kevin9foong/canopy_app/commit/a589e4577215f74ccf2010e10b587da64aedbde5))
* **tabs:** keep text typed right after Command+W out of the pane that closes ([#136](https://github.com/kevin9foong/canopy_app/issues/136)) ([1f7416e](https://github.com/kevin9foong/canopy_app/commit/1f7416edb25821801f9735cf12506bb051dfff9d))
* **tabs:** let go of a dragged tab wherever the pointer comes up ([#107](https://github.com/kevin9foong/canopy_app/issues/107)) ([b5e4db1](https://github.com/kevin9foong/canopy_app/commit/b5e4db1c58f06d1e6df71b11232a759ac5c99dd2))
* **tabs:** select a tab with Enter after a drag moved a tab ([#118](https://github.com/kevin9foong/canopy_app/issues/118)) ([5776010](https://github.com/kevin9foong/canopy_app/commit/57760105292baf44552c9fff46675430742ab0c9))
* **terminal:** clear a selection that a new pane width leaves on the wrong text ([#89](https://github.com/kevin9foong/canopy_app/issues/89)) ([8aa46e2](https://github.com/kevin9foong/canopy_app/commit/8aa46e2fe16a9846ce56b253429b913d27822536))
* **terminal:** deliver every key and paste to its own shell ([#126](https://github.com/kevin9foong/canopy_app/issues/126)) ([8e03cbc](https://github.com/kevin9foong/canopy_app/commit/8e03cbcf1c55ab9b97dac461f56698360ac8699d))
* **terminal:** give wide symbols two columns, as shells count them ([#77](https://github.com/kevin9foong/canopy_app/issues/77)) ([f95c6c6](https://github.com/kevin9foong/canopy_app/commit/f95c6c6947351979ca3ba6df45b87d0c9f5bd7ea))
* **terminal:** keep a pane at its newest output when it comes back with a new size ([#134](https://github.com/kevin9foong/canopy_app/issues/134)) ([0185f68](https://github.com/kevin9foong/canopy_app/commit/0185f6804ce3ffdf1f111a8183664b40d1272855))
* **terminal:** leave the blank rows after the text out of a copy ([#67](https://github.com/kevin9foong/canopy_app/issues/67)) ([8fb708b](https://github.com/kevin9foong/canopy_app/commit/8fb708b446f47925b76e03dc03cf73f1c405b041))
* **terminal:** run commands pressed during a change, and give their text to the right pane ([#133](https://github.com/kevin9foong/canopy_app/issues/133)) ([84f89bd](https://github.com/kevin9foong/canopy_app/commit/84f89bda3bf3ced8f8ddd4085a596f88c97240bd))
* **terminal:** show a picture larger than 64 KB ([#96](https://github.com/kevin9foong/canopy_app/issues/96)) ([ca3e489](https://github.com/kevin9foong/canopy_app/commit/ca3e489177033b53c8a94bc576d9a6b32bf3aab1))
* **terminal:** show an inline picture that a program sends without its size ([#95](https://github.com/kevin9foong/canopy_app/issues/95)) ([23e5cee](https://github.com/kevin9foong/canopy_app/commit/23e5ceea109513d357588ce0ba3fd8657e9052b9))
* **usage:** give the keys back to the terminal when the meter closes its panel ([#52](https://github.com/kevin9foong/canopy_app/issues/52)) ([ae0ca93](https://github.com/kevin9foong/canopy_app/commit/ae0ca93899c0d2f3d753504dd8e4247a5e0a3755))
* **window:** drop an open dialog when the last shell of a window ends ([#58](https://github.com/kevin9foong/canopy_app/issues/58)) ([118f4d1](https://github.com/kevin9foong/canopy_app/commit/118f4d155b9d977b80557fb1776d054976a7c5eb))

## [1.1.0](https://github.com/kevin9foong/canopy_app/compare/v1.0.0...v1.1.0) (2026-12-24)

### Features

* **mac:** open a new window with Command+N ([#50](https://github.com/kevin9foong/canopy_app/issues/50)) ([d6e1c25](https://github.com/kevin9foong/canopy_app/commit/d6e1c251080b6d231a82b5edaaba45107439da38))
* **restore:** start each restored pane in the folder it was in ([#44](https://github.com/kevin9foong/canopy_app/issues/44)) ([dff81f2](https://github.com/kevin9foong/canopy_app/commit/dff81f26cd8671352386d625b6600b6438802cbe))

### Bug Fixes

* **keys:** match keys on other layouts and keep them in the window ([#41](https://github.com/kevin9foong/canopy_app/issues/41)) ([71755fc](https://github.com/kevin9foong/canopy_app/commit/71755fc41a3a452c869cc04b3ff7d3ef0094ec82))
* **paths:** link a path that folds over rows and quote dropped names ([#42](https://github.com/kevin9foong/canopy_app/issues/42)) ([351b7c6](https://github.com/kevin9foong/canopy_app/commit/351b7c6db8617fe2bc0a4e381e0acbb135639cf0))
* **preview:** copy a PNG in the built app and survive deep Markdown ([#48](https://github.com/kevin9foong/canopy_app/issues/48)) ([79b7ba5](https://github.com/kevin9foong/canopy_app/commit/79b7ba575ac925aed65b103152523b8850a372d6))
* **session:** trust a reported folder only as a whole local path ([#45](https://github.com/kevin9foong/canopy_app/issues/45)) ([eaa15fd](https://github.com/kevin9foong/canopy_app/commit/eaa15fd7b194928faf947be759ccdfbbdfa541f1))
* **settings:** share settings between windows and keep what a change does not own ([#49](https://github.com/kevin9foong/canopy_app/issues/49)) ([5ae50dc](https://github.com/kevin9foong/canopy_app/commit/5ae50dcff58bc9ef117a6484d822c4d0c2ba01b2))
* **tabs:** keep the tab strip when a held tab goes away ([#47](https://github.com/kevin9foong/canopy_app/issues/47)) ([e158dd0](https://github.com/kevin9foong/canopy_app/commit/e158dd011407eae28e8c165aad7db2f1557b9c1b))
* **usage:** never replace Claude Code settings that cannot be read ([#46](https://github.com/kevin9foong/canopy_app/issues/46)) ([cff4619](https://github.com/kevin9foong/canopy_app/commit/cff46197d284ec071bf59a2fdb1b6a420c9abbaa))
