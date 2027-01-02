## [1.0.1](https://github.com/robsturgill/3d-model-muncher/compare/v1.0.0...v1.0.1) (2027-01-02)


### Bug Fixes

* **previews:** stop bulk image generation holding every model in memory ([c016730](https://github.com/robsturgill/3d-model-muncher/commit/c0167307cae51cb19ae5ee5bf03f8f584bbe5c59)), closes [#46](https://github.com/robsturgill/3d-model-muncher/issues/46)

# [1.0.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.18.0...v1.0.0) (2027-01-01)


### Bug Fixes

* **a11y:** announce bulk save progress every tenth instead of through the heading ([29e1d3a](https://github.com/robsturgill/3d-model-muncher/commit/29e1d3a51d6b158eb5c4eaba773be8814cffd995))
* **a11y:** give the progress bar its value, and name the bulk save one ([275fdc4](https://github.com/robsturgill/3d-model-muncher/commit/275fdc4748f4b218fff3e3b83811cb1d6b7cd1bb))
* **api:** accept file names with two dots in /api/load-model ([9524f76](https://github.com/robsturgill/3d-model-muncher/commit/9524f7676aa56545e98824aac374bf7e4aa13f7b))
* **api:** include hidden models in GET /api/models ([6741e6b](https://github.com/robsturgill/3d-model-muncher/commit/6741e6b551dd9e3ab519b7bfd1e48421343e7a0f))
* **api:** keep chosen pictures when regenerate reads a different set from the file ([5f3c8fb](https://github.com/robsturgill/3d-model-muncher/commit/5f3c8fb119f5da878485ab84ceadcfc4bf02ce39))
* **api:** keep the chosen picture order when regenerating ([cb1730d](https://github.com/robsturgill/3d-model-muncher/commit/cb1730d9c54d5373aa577a05e86e25e58b7175dc))
* **api:** keep what the user wrote when regenerating, uploading or saving ([ff5c66e](https://github.com/robsturgill/3d-model-muncher/commit/ff5c66e9152cd9afbfefa4fdb44915af9e835457))
* **api:** leave the .STL ending out of names taken from the file ([66b6502](https://github.com/robsturgill/3d-model-muncher/commit/66b6502de2aa03624f6f867d9fdb7175075008c2))
* **api:** regenerate and scan find model files ending in .STL ([dc556ec](https://github.com/robsturgill/3d-model-muncher/commit/dc556ecd1466b60533372fd18af0ccfbb04f51e0))
* **api:** report a sidecar as orphaned when only the other kind of model remains ([25f5910](https://github.com/robsturgill/3d-model-muncher/commit/25f591045c22ed836e438eeaad2fa2c66558e6bf))
* **api:** serve only raster pictures from /api/model-thumbnail ([d85b53e](https://github.com/robsturgill/3d-model-muncher/commit/d85b53e420cd1aa08e0afb40220fe9d5da86d455))
* **api:** serve v2 thumbnails from /api/model-thumbnail ([f537ae8](https://github.com/robsturgill/3d-model-muncher/commit/f537ae8c23c76cc386847fc08df69124f38e15e9))
* **backup:** restore collections that earlier versions accepted ([6fb83e6](https://github.com/robsturgill/3d-model-muncher/commit/6fb83e6f46312ebbce7c23e37031ccda23b12fa9))
* **backup:** validate restored collections and keep unmentioned ones ([5f972c2](https://github.com/robsturgill/3d-model-muncher/commit/5f972c2ca16afd54f0fc26e1fb4a085a5ae7d81e))
* **ci:** tag the Docker image with the version being released ([d0d1abf](https://github.com/robsturgill/3d-model-muncher/commit/d0d1abff34c3aa52246cbdac4b567d71c346ca16))
* **collections:** compute membership instead of writing it into sidecars ([901acbf](https://github.com/robsturgill/3d-model-muncher/commit/901acbfe93d83dd030e0e6b78b33c0c250db07e5))
* **collections:** hide members the index has not seen ([a95feee](https://github.com/robsturgill/3d-model-muncher/commit/a95feee99e0b24d39d5a8347923c144c76fd5227))
* **collections:** keep group ids unique and keep emptied groups ([c87b2aa](https://github.com/robsturgill/3d-model-muncher/commit/c87b2aa76055242d1aa1c38a2efee9152f241ba6))
* **collections:** never write or clear hidden for collection membership; upgrade only records ([ce3fb22](https://github.com/robsturgill/3d-model-muncher/commit/ce3fb2224f5f9823821080712a520aa0040d31da))
* **collections:** never write over an unreadable collections.json ([f4bf8e3](https://github.com/robsturgill/3d-model-muncher/commit/f4bf8e3c27f30e1bc16d4f6faa3f0446400851ae))
* **collections:** validate collection and restore payloads, keep restore all-or-nothing, warn on duplicate ids ([de50159](https://github.com/robsturgill/3d-model-muncher/commit/de501598530ffc8a74efe5e009052c73c541a3c8))
* **collections:** write the new file before rotating backups, one place for the path ([6b6dc94](https://github.com/robsturgill/3d-model-muncher/commit/6b6dc945bc52e5dd71a5aa7bb4e2e124f18e0cfc))
* correctness findings from review (delete, undo, ids, dot folders, locking, limits) ([646876a](https://github.com/robsturgill/3d-model-muncher/commit/646876ab97dabc71d1058a64e24c6b45f69db97a))
* data-safety findings from review (restore, undo, conversion, collections, pictures) ([42c7f3e](https://github.com/robsturgill/3d-model-muncher/commit/42c7f3ef318d911456db1b6ee3a3ff888d46e4c5))
* **deps:** patch the critical and high advisories in runtime dependencies ([40c948e](https://github.com/robsturgill/3d-model-muncher/commit/40c948eb2960179f2e2881a318cfee47138f5776))
* **index:** accept numeric names and notice a .stl to .STL rename ([41e1caa](https://github.com/robsturgill/3d-model-muncher/commit/41e1caa5b1d3203f212ebbe64c0f11a5af1ef31c))
* **index:** keep the cache for .STL files on case-insensitive volumes ([4fd7894](https://github.com/robsturgill/3d-model-muncher/commit/4fd789401e6e778366118cc80f11ec301967d22a))
* **index:** key the model index by sidecar path ([3ceeb57](https://github.com/robsturgill/3d-model-muncher/commit/3ceeb5714c84070d3b5f4fdba5188acba31b8476))
* **index:** report damaged sidecars instead of dropping them silently ([9f79bde](https://github.com/robsturgill/3d-model-muncher/commit/9f79bde89d881c1f122270adb20cda70fb9aefee))
* **media:** name images by content and delete them only when unreferenced ([efe51bf](https://github.com/robsturgill/3d-model-muncher/commit/efe51bf41c80db04dc0d9a6e856e84ab6e18b3a6))
* **migration:** do not let a deleted model block undoing older conversions ([6159100](https://github.com/robsturgill/3d-model-muncher/commit/61591001c6f2788afc697a1eb40a3bf87b5587f7))
* **migration:** keep undo and restore from overwriting or losing data ([90e4119](https://github.com/robsturgill/3d-model-muncher/commit/90e41197ae3e8a92e4989cc59c850101008f1111))
* **models:** remove deleted models from the index and collections ([0e1a1c7](https://github.com/robsturgill/3d-model-muncher/commit/0e1a1c788ca2b9262d3ced3876a175651bd92250))
* **security:** bound the cost of checking a request path ([bdf1d76](https://github.com/robsturgill/3d-model-muncher/commit/bdf1d769ea374f321f03c54585e9c7eea6c0e69f))
* **security:** do not write G-code through a linked file ([1cbd592](https://github.com/robsturgill/3d-model-muncher/commit/1cbd5920c1bf723f457dfe7141514a1d77840d77))
* **security:** encode the download address before using it as a link ([c1ff30e](https://github.com/robsturgill/3d-model-muncher/commit/c1ff30e6b45890f3f5139655475775dedfa12b98))
* **security:** keep file names out of log format strings ([328162b](https://github.com/robsturgill/3d-model-muncher/commit/328162b9e35b806f65c6c88ad3a97cd94588943b))
* **security:** keep request paths inside the models folder ([5564763](https://github.com/robsturgill/3d-model-muncher/commit/55647637d82c42b223b6cbfa92121d275639e6b0))
* **security:** keep serving requests while delete-models checks a long list ([b14bb52](https://github.com/robsturgill/3d-model-muncher/commit/b14bb52cc393a7e7be018adcc1ea23f70a613e49))
* **security:** keep the remaining file names out of log format strings ([44d5cb5](https://github.com/robsturgill/3d-model-muncher/commit/44d5cb53ee8f98fe8fa4df3ba10eefdafcb8ef07))
* **security:** trim folder names without a backtracking regex ([c188914](https://github.com/robsturgill/3d-model-muncher/commit/c1889148411ee3e5e1f222e82d1f0a7fffb7d91e))
* **security:** write only JSON sidecars from save-model ([e12e179](https://github.com/robsturgill/3d-model-muncher/commit/e12e1796aa253ec4c045a928f875becce2e69040))
* **server:** remove files a killed process left behind at startup ([62e6273](https://github.com/robsturgill/3d-model-muncher/commit/62e627306513ddc7b3de56f2b95da400bdcc2687))
* **ui:** do not allow editing a model whose full details did not load ([bc55d43](https://github.com/robsturgill/3d-model-muncher/commit/bc55d43a210962db6133cafb3e81afa984921f2f))
* **ui:** download related files with # or % in their names from the model card ([682244f](https://github.com/robsturgill/3d-model-muncher/commit/682244fc4743cdc6b0976cf001747605de924b90))
* **ui:** drop models that no longer match the filter after a bulk save ([20b765a](https://github.com/robsturgill/3d-model-muncher/commit/20b765af0e50a615aa5471ea9c61f2ca2dc5b292))
* **ui:** let the release notes dialog scroll ([89554e9](https://github.com/robsturgill/3d-model-muncher/commit/89554e96477302ef2292b019c9c72b350641aedc))
* **ui:** list generated images that failed to save and offer a retry ([ee6343e](https://github.com/robsturgill/3d-model-muncher/commit/ee6343e585a02f6866a8d4ff9b954f223a0ffc40))
* **ui:** make Refresh read the disk again and tidy drawer loading and save errors ([50ca41f](https://github.com/robsturgill/3d-model-muncher/commit/50ca41fc9ed2728562ae9908cb68d1bdcc76cccc))
* **ui:** open and download model files with # or % in their names ([cc18c40](https://github.com/robsturgill/3d-model-muncher/commit/cc18c4068082805390d4e73d0404babe71f431f5))
* **ui:** say why regeneration failed and refresh what did regenerate ([a64ea7e](https://github.com/robsturgill/3d-model-muncher/commit/a64ea7ec5c759f082540b1dd40c34f2e14e3db31))
* **ui:** show bulk edit progress and report saves that failed ([eb6ef4c](https://github.com/robsturgill/3d-model-muncher/commit/eb6ef4cfae95c1d2486d8f12a40872198e8d1803))
* **ui:** show each failed model's path in the bulk save list ([618c0ab](https://github.com/robsturgill/3d-model-muncher/commit/618c0ab786a4605e3cdc0bdbf2b0da7b7e905139))
* **ui:** stop showing stale or missing data with the lightweight listing ([93d8f2b](https://github.com/robsturgill/3d-model-muncher/commit/93d8f2ba4481420a30f6da993b2048c31c111470))
* **ui:** time out a bulk save that is never answered, and abort in-flight saves on Cancel ([b7f7c3e](https://github.com/robsturgill/3d-model-muncher/commit/b7f7c3ea6b1cf016a795b9fa63b305ae4b6f2d5a))
* **ui:** work out bulk edits as they are saved so progress shows at once ([a362bf5](https://github.com/robsturgill/3d-model-muncher/commit/a362bf5c998efd098b27b94648ee70d59f71e6d7))
* **upload:** keep the thumbnail parsed from the file ([44444e2](https://github.com/robsturgill/3d-model-muncher/commit/44444e2e9e83831b3b83deba288565b78c2a60f5))


### Features

* add image extraction and migration functionality to optimize model metadata ([4f6e1cc](https://github.com/robsturgill/3d-model-muncher/commit/4f6e1cc797ee679cdb1319188e2a834296445ccc))
* **api:** add the query parameters a paged model list needs ([40b445b](https://github.com/robsturgill/3d-model-muncher/commit/40b445bd547b86be35bed7abd56b4c20012be8b4))
* **collections:** store collection pictures as files instead of inline data ([47536f3](https://github.com/robsturgill/3d-model-muncher/commit/47536f39a5982cf3ec4cc60dae9dc8e6c21b8255))
* enhance image extraction and storage for user-uploaded images in ModelDetailsDrawer, deprecating base64 encoding when saving ([7dec47e](https://github.com/robsturgill/3d-model-muncher/commit/7dec47e833ea8ba022d09602ab7f2c483be6a24e))
* enhance image handling for v2 models by normalizing URLs and deleting orphaned images ([5611bb7](https://github.com/robsturgill/3d-model-muncher/commit/5611bb700ec564b53d90b6cfa5c0075bc3f570b0))
* implement pagination and metadata fetching for model API endpoints ([8c2ea72](https://github.com/robsturgill/3d-model-muncher/commit/8c2ea722463744e4ff19c3a70915e4240c9bbc64))
* **index:** add incremental sync and an on-disk cache to the model index ([c9fa8ba](https://github.com/robsturgill/3d-model-muncher/commit/c9fa8ba6fa0bdeace8489c3567b0b360829d7538))
* **migration:** replace one-click migration with dry run, snapshot, verify and rollback ([a9fe226](https://github.com/robsturgill/3d-model-muncher/commit/a9fe226a5f817e96eeadd078279d07f439805aab))
* phase1 implement in-memory model index for faster lookups and updates ([26a355a](https://github.com/robsturgill/3d-model-muncher/commit/26a355aec2274c6d1478daf6746d308c01d7d922))
* **ui:** check, confirm, follow and undo the image migration in Settings ([4949758](https://github.com/robsturgill/3d-model-muncher/commit/4949758cccd707ebce851342cd7f4f850f507f63))
* **ui:** page the library on the server instead of loading every model ([4de145b](https://github.com/robsturgill/3d-model-muncher/commit/4de145b915450a3db87da46c0249510204985dbe))


### Performance Improvements

* **server:** update the index per sidecar instead of rebuilding it ([40dd53c](https://github.com/robsturgill/3d-model-muncher/commit/40dd53cc62b37adfa760e73961936c863e6d8a90))


### BREAKING CHANGES

* **ui:** saving or uploading a model now keeps its pictures in the
.munchie_media folder inside the models directory instead of inside
munchie.json. Earlier versions cannot show pictures stored this way, so back
up your models directory before upgrading. GET /api/models no longer returns
parsedImages or userDefined (use GET /api/load-model?id=).

# [0.18.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.17.0...v0.18.0) (2026-07-29)


### Bug Fixes

* **collections:** keep filter state and the models on screen in agreement ([c0fbc8e](https://github.com/robsturgill/3d-model-muncher/commit/c0fbc8ef8d2a00880c78720f26f69599fbf0253f))
* **collections:** make modelIds authoritative and stop read-path rewrites ([468c54e](https://github.com/robsturgill/3d-model-muncher/commit/468c54e75d1788928ebc9928edfdf14a642fea3c))
* **collections:** show user-chosen cover images again ([4993a66](https://github.com/robsturgill/3d-model-muncher/commit/4993a667a8efad829076ebe9bfdf5afa28360a75))
* **deps:** resolve 22 of 27 audited advisories within existing ranges ([1c533a4](https://github.com/robsturgill/3d-model-muncher/commit/1c533a408a9654c3eeab671dd7367a1e02008e82))


### Features

* **collections:** group model variants inside a collection ([7178f40](https://github.com/robsturgill/3d-model-muncher/commit/7178f406319eb2309d04e580a787df306abb0984))

# [0.17.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.16.4...v0.17.0) (2026-04-02)


### Bug Fixes

* 3MF rendering of normal material ([81a9669](https://github.com/robsturgill/3d-model-muncher/commit/81a9669476f99cecd033d4ef56e73cef85c29e26))
* bulk image generation support for normal material setting ([560b770](https://github.com/robsturgill/3d-model-muncher/commit/560b77004b21c4e44eef30f8382c4c91376a445f))


### Features

* add default material type setting and update related components ([a254cf4](https://github.com/robsturgill/3d-model-muncher/commit/a254cf4230a8cceec045a2513be0cb052acf5fe0))
* add Markdown editor for model description and note fields ([5f696b4](https://github.com/robsturgill/3d-model-muncher/commit/5f696b4f9e3a21cf7bff5b4cba074e6585744a86))

## [0.16.4](https://github.com/robsturgill/3d-model-muncher/compare/v0.16.3...v0.16.4) (2026-03-31)


### Bug Fixes

* restore default model color input to GeneralTab, new tests added ([41b3635](https://github.com/robsturgill/3d-model-muncher/commit/41b36351f3e609e2d0d1d20c26e49ff825e7bb39))

## [0.16.3](https://github.com/robsturgill/3d-model-muncher/compare/v0.16.2...v0.16.3) (2026-03-31)


### Bug Fixes

* update Docker publish workflow ([5b049f8](https://github.com/robsturgill/3d-model-muncher/commit/5b049f89addf641b9ec8efddf2440930d447f92c))

## [0.16.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.16.1...v0.16.2) (2026-03-31)


### Bug Fixes

* update Docker publish workflow to handle release events and refine tag conditions ([ffc9769](https://github.com/robsturgill/3d-model-muncher/commit/ffc9769dc49bfbc27b3eb5926b7a31e22467508f))

## [0.16.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.16.0...v0.16.1) (2026-03-22)


### Bug Fixes

* enhance security and update release dialog with other features added ([bc95c13](https://github.com/robsturgill/3d-model-muncher/commit/bc95c13884e143cb03821b92f35b5c04bc99fd92))

# [0.16.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.15.3...v0.16.0) (2026-03-22)


### Bug Fixes

* add duplicate file handling and model selection in IntegrityTab component ([a714322](https://github.com/robsturgill/3d-model-muncher/commit/a714322934aad12d3cf16a72b9081c4d7c7f342f))
* enhance backup and restore functionality with strategy options and history display ([ce6cee2](https://github.com/robsturgill/3d-model-muncher/commit/ce6cee24f284ff218ded6085b6b7bc0c146080ee))
* enhance release notes dialog behavior to show only once on initial load ([03d4805](https://github.com/robsturgill/3d-model-muncher/commit/03d48059cefe17ae180136cec7b1eeb6aaf2c661))


### Features

* add currency symbol configuration and display across components ([3377779](https://github.com/robsturgill/3d-model-muncher/commit/33777794bdf098d9ba3f4b3bc37a285223fd1301))
* add data-testid attributes for improved testing in FilterSidebar, ModelCard, and SelectionModeControls components ([2eac4cb](https://github.com/robsturgill/3d-model-muncher/commit/2eac4cbf1e8fbdbbd9b0813bc8ee822ddb8f167d))
* add initial CLAUDE.md file with project overview and development commands ([8fdd889](https://github.com/robsturgill/3d-model-muncher/commit/8fdd889ac2acb595c2bb1c22449a7d0061eb1a13))
* add TagsTab component for global tag management with search, rename, and delete functionality ([e341213](https://github.com/robsturgill/3d-model-muncher/commit/e3412131b274e4156badd2661d99d11390f5ff9d))
* category sorting and management features in Settings and Categories components ([be9346e](https://github.com/robsturgill/3d-model-muncher/commit/be9346eb5545bc08b57759a62cc2ccfa7aeaf45d))
* integrate SettingsSidebar into App component and update SettingsPage to use controlled tab state ([e88d82e](https://github.com/robsturgill/3d-model-muncher/commit/e88d82ec79a3b5815e244784573d5c6ad92e0e29))
* replace category buttons with Select component for improved UI and usability ([da3a49c](https://github.com/robsturgill/3d-model-muncher/commit/da3a49c79db2b5bf1021ed4f5a83703343d2e2ec))

## [0.15.3](https://github.com/robsturgill/3d-model-muncher/compare/v0.15.2...v0.15.3) (2025-12-22)


### Bug Fixes

* docker backend build command to correct gcode parsing issue, removed duplicate gcodeParser.js ([f22566e](https://github.com/robsturgill/3d-model-muncher/commit/f22566e1884bc716d98623d2975690fadad96c83))

## [0.15.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.15.1...v0.15.2) (2025-12-18)


### Bug Fixes

* implement case-insensitive file path comparisons in model handling ([16c6da1](https://github.com/robsturgill/3d-model-muncher/commit/16c6da15cb0a845f693b13697b724c2050c330cd))
* improve file extension handling for .stl and .3mf in various components and add tests ([9c700c5](https://github.com/robsturgill/3d-model-muncher/commit/9c700c5af55f9e8fafd8075ac795b3a2e8cbcb24)), closes [#62](https://github.com/robsturgill/3d-model-muncher/issues/62)
* reported path issue with file integrity check and uploadmodel test fix ([a4d8d25](https://github.com/robsturgill/3d-model-muncher/commit/a4d8d251c97a0c69c9684bd49e6bab1e76bb47bd))

## [0.15.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.15.0...v0.15.1) (2025-12-14)


### Bug Fixes

* add bulk image generation cancellation and update release notes dialog ([4ec4a76](https://github.com/robsturgill/3d-model-muncher/commit/4ec4a765b41c6da5f2cb72224065637e29106471))
* update Node.js version to 22 in workflow and Dockerfile ([8d099ea](https://github.com/robsturgill/3d-model-muncher/commit/8d099ea7e4bb0ef72e05ee381c602d7edd3f6e0c))
* updated file integrity options to select both 3MF and STL types to run actions ([37cd76f](https://github.com/robsturgill/3d-model-muncher/commit/37cd76f29e7d30168e48860c95a7d7e9fde958b4))

# [0.15.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.14.4...v0.15.0) (2025-11-29)


### Bug Fixes

* enhance G-code support with improved extraction and file preservation ([48b054a](https://github.com/robsturgill/3d-model-muncher/commit/48b054acbc10edb20de506efe7dd364152a6f4fd))
* enhance G-code tests, handling with path validation and update README for clarity ([1c14df9](https://github.com/robsturgill/3d-model-muncher/commit/1c14df9d01cac3048809e97252eb85d575417d47))
* g-code enhancement for storing file with model not just processing ([4243aac](https://github.com/robsturgill/3d-model-muncher/commit/4243aac0ec9e30f7efe83756714802ae2043a2c7))
* handling related files view button when uploading gcode file types ([6bd80e8](https://github.com/robsturgill/3d-model-muncher/commit/6bd80e85e6efe1fdd502323a43b6e669c51173e0))
* implement G-code archive filtering in upload and scan processes ([156e689](https://github.com/robsturgill/3d-model-muncher/commit/156e6894a1f070010c92dd8c2233cf1651dd1709))
* update normalizeTime function to round up minutes when hours are present ([b463f9b](https://github.com/robsturgill/3d-model-muncher/commit/b463f9b507604381e3977dac6ee9a3fbb01c9849))


### Features

* add G-code settings and  G-code parsing ([f8283a5](https://github.com/robsturgill/3d-model-muncher/commit/f8283a591f6fe900437167784d546f0acd04f961)), closes [#43](https://github.com/robsturgill/3d-model-muncher/issues/43)

## [0.14.4](https://github.com/robsturgill/3d-model-muncher/compare/v0.14.3...v0.14.4) (2025-11-28)


### Bug Fixes

* add 'Show Missing Images' filter option in FilterSidebar and update related state management ([7fa3a7d](https://github.com/robsturgill/3d-model-muncher/commit/7fa3a7db6d14453355bf089d569fad37161f48f9)), closes [#52](https://github.com/robsturgill/3d-model-muncher/issues/52)
* add sort by option in settings and update related state management in filters ([32e01c2](https://github.com/robsturgill/3d-model-muncher/commit/32e01c2428b1dc015b84fab9bc2b698439fa7c28))

## [0.14.3](https://github.com/robsturgill/3d-model-muncher/compare/v0.14.2...v0.14.3) (2025-10-12)


### Bug Fixes

* collections in the main grid now respect the active search, category, and tag filters ([a4e2709](https://github.com/robsturgill/3d-model-muncher/commit/a4e2709298bb4a50cb86e14576858b1a2987064c)), closes [#54](https://github.com/robsturgill/3d-model-muncher/issues/54)
* drawer handling to close when clicked outside but prevent accidental close when editing ([77ba9eb](https://github.com/robsturgill/3d-model-muncher/commit/77ba9ebf1ed9145b4b4031981fb688019ba595b8))
* improve dropdown behavior for tag input field, only display after initial character input ([ebe902d](https://github.com/robsturgill/3d-model-muncher/commit/ebe902d5bfd39ef2c51cf8b86f0b97aacdd90233))
* normalize category selection saved value across edit modes ([60eb2b5](https://github.com/robsturgill/3d-model-muncher/commit/60eb2b57bbb6bc6b6a8aa99e38fadda25aa289d8)), closes [#53](https://github.com/robsturgill/3d-model-muncher/issues/53)
* toggle for showing more tags in the FilterSidebar, moved clear filter to footer ([8889383](https://github.com/robsturgill/3d-model-muncher/commit/8889383a16e466cd9c251c00aa26bb39b388f989))

## [0.14.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.14.1...v0.14.2) (2025-10-11)


### Bug Fixes

* add removal functionality for selected models in collection editing ([b164884](https://github.com/robsturgill/3d-model-muncher/commit/b16488489f7270696c93cb6a8923835d4fe9b711))
* enhance collection editing with mode toggle, select new or from existing collection ([8dae0cb](https://github.com/robsturgill/3d-model-muncher/commit/8dae0cbb8851f60c1eec7e48099f0792061e7da2)), closes [#50](https://github.com/robsturgill/3d-model-muncher/issues/50)
* implement selection controls in collection view, refactored select mode to reusable component ([0ab7e70](https://github.com/robsturgill/3d-model-muncher/commit/0ab7e70444782d59c2f8d680a05737db4f6f5e45)), closes [#51](https://github.com/robsturgill/3d-model-muncher/issues/51)
* improve collection display for list view, added missing actions button for collection ([e818b6a](https://github.com/robsturgill/3d-model-muncher/commit/e818b6a8fb2f1087f11c809fee38242d92cedb8b))
* reordered bulk edit drawer options, moved image generation into section, updated icons ([acb20d8](https://github.com/robsturgill/3d-model-muncher/commit/acb20d873b493a91c20790e7319654b1940fcf18)), closes [#26](https://github.com/robsturgill/3d-model-muncher/issues/26)

## [0.14.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.14.0...v0.14.1) (2025-10-10)


### Bug Fixes

* implement add/remove model from collection functionality and update hidden model handling ([774cada](https://github.com/robsturgill/3d-model-muncher/commit/774cada1e49b78e7c211c181a9b27bc03ad5cd5c))

# [0.14.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.13.3...v0.14.0) (2025-10-09)


### Bug Fixes

* default category to 'Uncategorized' in CollectionEditDrawer ([dd68423](https://github.com/robsturgill/3d-model-muncher/commit/dd68423f5e68ee7e4ad370a4516547a509e7781b))
* enhance drawer to limit closing when editing ([666fd95](https://github.com/robsturgill/3d-model-muncher/commit/666fd95b8e71888bc8af0f0dfcfa6f5c492bfd5e))
* file type filter to control collection visibility in model views ([e85c39e](https://github.com/robsturgill/3d-model-muncher/commit/e85c39e2af5c2ea0d6dc3deb46058b1a651b2e73))
* implement worker-specific config handling to avoid clobbering main config during tests ([8fdd5ae](https://github.com/robsturgill/3d-model-muncher/commit/8fdd5ae22d354039885032c936c4caf38756c72c))
* issue with hidden model filter when exiting collection view ([2c7c9be](https://github.com/robsturgill/3d-model-muncher/commit/2c7c9be0ccb0960b29480a70ab1c89e4593b9102))
* persist STL print setting changes when regenerating munchie.json ([5f2f48b](https://github.com/robsturgill/3d-model-muncher/commit/5f2f48be6627411dc75f7fe31d211d2af7a8d5e7))
* sorting functionality for collections ([1b3c352](https://github.com/robsturgill/3d-model-muncher/commit/1b3c352104dbc183cd083cee5463a31f1d3fa671))
* update event handling that prevented tag autocomplete selection for collection edits ([3fcfada](https://github.com/robsturgill/3d-model-muncher/commit/3fcfada65660877ea7a47c94ec047a88a005bf2f))
* update test and server collection file handling ([a6ac813](https://github.com/robsturgill/3d-model-muncher/commit/a6ac8132386b13866ea26cbe671f49c265b8e173))


### Features

* add collections feature with CRUD operations ([31422b4](https://github.com/robsturgill/3d-model-muncher/commit/31422b4b9ebf567c7e6138e98a88a1f5fc4ca9ce)), closes [#42](https://github.com/robsturgill/3d-model-muncher/issues/42)
* add STL-specific print settings fields, disabled or hidden for 3mf files ([04feec4](https://github.com/robsturgill/3d-model-muncher/commit/04feec40ef93a6a1fec66b6ef7d017a877245464))
* enhance backup and restore functionality to include collections ([1605cf2](https://github.com/robsturgill/3d-model-muncher/commit/1605cf28146984b1bcd634c692fc28786b2db16b))
* enhance ModelUploadDialog with category and tags support for uploaded models ([16277dc](https://github.com/robsturgill/3d-model-muncher/commit/16277dcfee8d37a67ef4d8d72188aa0217f5575a))
* enhance TagsInput component for dynamic suggestions (autocomplete) ([5c815cd](https://github.com/robsturgill/3d-model-muncher/commit/5c815cd2efcca21215a89ec7d50d9ecbdf2daf46)), closes [#25](https://github.com/robsturgill/3d-model-muncher/issues/25)

## [0.13.3](https://github.com/robsturgill/3d-model-muncher/compare/v0.13.2...v0.13.3) (2025-10-02)


### Bug Fixes

* enhance model selection with shift-click range support and update event handling ([c0d87d5](https://github.com/robsturgill/3d-model-muncher/commit/c0d87d5d327ac5e4a9c6339ab0a8ded71135d173)), closes [#45](https://github.com/robsturgill/3d-model-muncher/issues/45)
* implement category selection navigation from settings to models view ([2358b1b](https://github.com/robsturgill/3d-model-muncher/commit/2358b1b5e9109f3bef73457cbaf348382e0bf688))

## [0.13.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.13.1...v0.13.2) (2025-09-28)


### Bug Fixes

* download functionality by preserving subdirectory structure and improving filename handling ([3b713a3](https://github.com/robsturgill/3d-model-muncher/commit/3b713a3a3342ffd009c85415f1256d4765894161))
* show release notes dialog only for major.minor version changes and persist user preference ([49e24c4](https://github.com/robsturgill/3d-model-muncher/commit/49e24c49efde279fa443c3eb25caea9f9bf32a3c))

## [0.13.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.13.0...v0.13.1) (2025-09-28)


### Bug Fixes

* add preview generation for uploaded models, increase file upload size limit to 1GB ([c13d713](https://github.com/robsturgill/3d-model-muncher/commit/c13d713c53f8caeba9ea01dc55b0417286e12d51)), closes [#28](https://github.com/robsturgill/3d-model-muncher/issues/28)
* additional hardening, prevent accidental overwrites of model files by remapping to munchie JSON ([7c2c761](https://github.com/robsturgill/3d-model-muncher/commit/7c2c761d602a7aee2e52ca10a58968460a9c6e42))
* category list disappearing from bulk edit drawer ([ad89604](https://github.com/robsturgill/3d-model-muncher/commit/ad89604e83ca099bdace03190f164876b0263d23))
* disable generate image button when other bulk edits are attempted, styling updates to drawer ([2d7d7c7](https://github.com/robsturgill/3d-model-muncher/commit/2d7d7c765aeb4e394ea39b67b101dfe181699158))
* reset image generation state on drawer close to prevent lingering alerts ([0da234b](https://github.com/robsturgill/3d-model-muncher/commit/0da234b93c284d34ce44974224ce0a4297b54325))

# [0.13.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.12.2...v0.13.0) (2025-09-28)


### Bug Fixes

* change default 3d model color in settings and update related components ([49b676b](https://github.com/robsturgill/3d-model-muncher/commit/49b676b2e3670177ab1a76b457c2008b47801456)), closes [#29](https://github.com/robsturgill/3d-model-muncher/issues/29)
* enhance image generation handling and UI feedback in BulkEditDrawer ([b076b84](https://github.com/robsturgill/3d-model-muncher/commit/b076b849065d6725a2396cba7ad68721a731d3a6))
* improve duplicate file removal dialog layout with overflow handling ([61c5790](https://github.com/robsturgill/3d-model-muncher/commit/61c5790ac6be90287b35beb187783f88567c3a14)), closes [#39](https://github.com/robsturgill/3d-model-muncher/issues/39)
* remove duplicate group in UI after selecting a file to keep, without having to rescan ([c37657f](https://github.com/robsturgill/3d-model-muncher/commit/c37657f6e9ab79f25ff10e8301640962e0ec2fcf)), closes [#40](https://github.com/robsturgill/3d-model-muncher/issues/40)
* update license display strings to use standardized abbreviations found across models ([599bdb9](https://github.com/robsturgill/3d-model-muncher/commit/599bdb9df7a4619ef5b26bcfe4d1ae47b01e647a)), closes [#34](https://github.com/robsturgill/3d-model-muncher/issues/34)


### Features

* bulk create thumbnails for models with no images, simpler logging, verbose switch in settings ([b8fe4fd](https://github.com/robsturgill/3d-model-muncher/commit/b8fe4fdece83b2469fcd50a6aea8394465fc1fe8)), closes [#30](https://github.com/robsturgill/3d-model-muncher/issues/30)

## [0.12.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.12.1...v0.12.2) (2025-09-27)


### Bug Fixes

* add clear to filter search, ctrl k to focus, escape to clear ([403b3d5](https://github.com/robsturgill/3d-model-muncher/commit/403b3d576abeb7c33bb18af35c87df7fdefb2d80)), closes [#33](https://github.com/robsturgill/3d-model-muncher/issues/33)
* always render footer in ModelCard to maintain layout stability during selection mode ([eae96d5](https://github.com/robsturgill/3d-model-muncher/commit/eae96d523fa620ca5d97514936a3fce5a3501f29)), closes [#31](https://github.com/robsturgill/3d-model-muncher/issues/31)
* enhance model directory handling in settings to load from other paths w/o server restart ([abf5552](https://github.com/robsturgill/3d-model-muncher/commit/abf5552023444608b3d5bfcb46dcc250936b9a35))
* improve file & path text overflow display, truncation, scrolling in model detail drawer ([d640c5d](https://github.com/robsturgill/3d-model-muncher/commit/d640c5d90863231dc9a959e0fa55161037bc64c6))
* prevent double-submit on save and update button state during saving ([2086e78](https://github.com/robsturgill/3d-model-muncher/commit/2086e78ce8cbe722cd97ef497c1301825be9807e)), closes [#27](https://github.com/robsturgill/3d-model-muncher/issues/27)
* reduce gap in Card componen ([71e9cde](https://github.com/robsturgill/3d-model-muncher/commit/71e9cdef04f46a18d561d454298b53236d1b6d1e))
* restoring description, handle clearing user-defined description in model save process ([de6c923](https://github.com/robsturgill/3d-model-muncher/commit/de6c9237cbe9590f48d6a5ebbf97b51ee45f734d)), closes [#35](https://github.com/robsturgill/3d-model-muncher/issues/35)
* update bulk edit save buttons to show loading spinner ([11b72c3](https://github.com/robsturgill/3d-model-muncher/commit/11b72c3ceba200ce48ac562bbb3260b64a3c7076))
* use scrollarea to remove native scrollbars in settings tag listing and dialog ([0da6810](https://github.com/robsturgill/3d-model-muncher/commit/0da6810b4c20fbaefede2255475aa634acd6c72a)), closes [#32](https://github.com/robsturgill/3d-model-muncher/issues/32)

## [0.12.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.12.0...v0.12.1) (2025-09-26)


### Bug Fixes

* updated release notes dialog ([ce1f8cb](https://github.com/robsturgill/3d-model-muncher/commit/ce1f8cbc195affc484314c16b440c391d6992de7))

# [0.12.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.11.0...v0.12.0) (2025-09-26)


### Bug Fixes

* adjust spacing in FilterSidebar component for new sort by field ([6e93140](https://github.com/robsturgill/3d-model-muncher/commit/6e9314051ab04eefdd6c373c06955fe0227f8439))


### Features

* add created and lastModified timestamps to model metadata ([2ba5af1](https://github.com/robsturgill/3d-model-muncher/commit/2ba5af1e32d1020e6ae7dd3164de559dee9d2393))
* add model upload functionality with folder management ([253f5d3](https://github.com/robsturgill/3d-model-muncher/commit/253f5d3d5b034e8d425d44fec2948d6cbeb494a3))
* add sorting functionality to model filters ([e720c0e](https://github.com/robsturgill/3d-model-muncher/commit/e720c0e13310f9de741222e58c1dbb07c529c66b))

# [0.11.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.10.1...v0.11.0) (2025-09-25)


### Bug Fixes

* better styling management, increased default font-size ([18bb21f](https://github.com/robsturgill/3d-model-muncher/commit/18bb21fa642cc46e7e47829b20d95ff5553e9570))
* bulk edit related files with same names but different filetypes ([ede76fb](https://github.com/robsturgill/3d-model-muncher/commit/ede76fb3f248aad36d6e3d4726143a0553947387))
* improve styling and layout in various components ([b083552](https://github.com/robsturgill/3d-model-muncher/commit/b083552d43854586f00538011be305ebe8050082))
* integrate legacy image migration into scan endpoint, removed migration button from settings ([cfc80d1](https://github.com/robsturgill/3d-model-muncher/commit/cfc80d1d166b270ad14bd6d219b8b039745be654))
* positioned download button to bottom of model card for consistency ([307bb30](https://github.com/robsturgill/3d-model-muncher/commit/307bb30d7d027d1efa0a7ba468ba4cbe7a48d25f))


### Features

* added bulk editing related files, can now link other models together ([1dd0bb3](https://github.com/robsturgill/3d-model-muncher/commit/1dd0bb367713c17cb2dfb50b47f72434025acfb3))

## [0.10.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.10.0...v0.10.1) (2025-09-24)


### Bug Fixes

* add configurable model card fields and printed badge visibility ([b9ab6cf](https://github.com/robsturgill/3d-model-muncher/commit/b9ab6cfab385ef1b445bb7fc09ee9e94afa87b1d)), closes [#15](https://github.com/robsturgill/3d-model-muncher/issues/15)

# [0.10.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.9.0...v0.10.0) (2025-09-24)


### Bug Fixes

* loading indicators for refresh and initalizing large libraries ([51d71c3](https://github.com/robsturgill/3d-model-muncher/commit/51d71c36fa7f93252d38f539e76ac22596de7ec3)), closes [#20](https://github.com/robsturgill/3d-model-muncher/issues/20)
* toast secondary text color, fix drawer width on smaller screens exceeding container ([3d07acc](https://github.com/robsturgill/3d-model-muncher/commit/3d07acced08196eadb47e4889a59effcafc3e95d)), closes [#21](https://github.com/robsturgill/3d-model-muncher/issues/21)


### Features

* add image capture functionality to ModelViewer3D and saving to model images ([3b1c79c](https://github.com/robsturgill/3d-model-muncher/commit/3b1c79c2d71eb584f438ff276f436e1063a8123c))

# [0.9.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.8.0...v0.9.0) (2025-09-23)


### Bug Fixes

* changed alert styling in bulkEditDrawer, image size issue in settings support ([2f392ce](https://github.com/robsturgill/3d-model-muncher/commit/2f392ce87013d9045746d379e6633d2bb1a385a6))
* cleanup how ai generated content replaces field content when saving ([63fc591](https://github.com/robsturgill/3d-model-muncher/commit/63fc591d3bd1e8366175aaf98615efd2940b7ad2))
* enforce model directory containment for saved files ([997ba0f](https://github.com/robsturgill/3d-model-muncher/commit/997ba0fa108e497a341bb36724776811c8f3fa0f))
* enhance ai-gen experiment saving by updating top-level category and tags ([f35d536](https://github.com/robsturgill/3d-model-muncher/commit/f35d536bd0c07f6625cf5d07c6202d7b52b0c0d1))
* enhance model loading and saving by implementing id-based lookups ([ffac84c](https://github.com/robsturgill/3d-model-muncher/commit/ffac84cc4ac0b37e6f25ec8e4c8e9fe9dc47c082))
* enhance munchie JSON processing so  userDefined thumbnail and imageOrder are set correctly ([cf36689](https://github.com/robsturgill/3d-model-muncher/commit/cf36689f6718c35231c0d9e784fbeadd90507ab6))
* error reporting if no google api key is present, updated readme for adding api key ([6613e85](https://github.com/robsturgill/3d-model-muncher/commit/6613e8545c649a63c9ec568c71ec504810a64699))
* **experimental:** drawer layout and styling, category options, ai error messaging ([7322962](https://github.com/robsturgill/3d-model-muncher/commit/7322962e4e4543d813f486498df70ae2040cd107))
* **experimental:** user prompt issue, select other from templates to display field for input ([1f0861e](https://github.com/robsturgill/3d-model-muncher/commit/1f0861ec38278598de5a2135ad8a70e36bd82fe3))
* image gallery exceeding browser window when fullscreen ([01ebfb0](https://github.com/robsturgill/3d-model-muncher/commit/01ebfb0f8c250d61adac4a6631213630c4fb00af))
* improve image persistance for user added images and image ordering ([52f708b](https://github.com/robsturgill/3d-model-muncher/commit/52f708b96a4b57214e5301ec079af9c7a0cf5505))
* persist user added images, order and refactored how parsed images are separate from user images ([e843316](https://github.com/robsturgill/3d-model-muncher/commit/e8433161c6d4c74cdeaeba9d6c915d30ce2e8de1))
* persist user images with regeneration, improve image ordering method ([066b240](https://github.com/robsturgill/3d-model-muncher/commit/066b240bf488b1cbdbe7319110391fb6a2e6ade5))
* preserve user description and related files when regenerating json ([a6c8124](https://github.com/robsturgill/3d-model-muncher/commit/a6c8124a79def9432de459316318a674c25fd375))
* refactor userDefined structure in model-related components ([edb63dc](https://github.com/robsturgill/3d-model-muncher/commit/edb63dc63ca3347d51ca45339325fbbe2beafb64))
* switched to use userDefined description for generative ai ([442d74c](https://github.com/robsturgill/3d-model-muncher/commit/442d74c4b9836565a75638429d37261e8f407d1e))
* thumbnail image not displaying in settings, other styling updates ([efbcef0](https://github.com/robsturgill/3d-model-muncher/commit/efbcef07e2fa3e3133bf2ae6ab102334415233c9))


### Features

* add migration endpoint for legacy images and implement release notes dialog ([eca6972](https://github.com/robsturgill/3d-model-muncher/commit/eca6972093b8cdf9b71a042dfa7060debfcc44cf))
* add options to include image and model name in AI prompts ([d647121](https://github.com/robsturgill/3d-model-muncher/commit/d64712165d88ba3a6d83357ac36b915971505393))
* added experimental AI workflow to suggest metadata for description, category, and tags ([0fa647f](https://github.com/robsturgill/3d-model-muncher/commit/0fa647f8c89ee4c82516ba8293f5938ca0fa92cb))
* allow restoring of descriptions to original, user changes are stored separately ([0907694](https://github.com/robsturgill/3d-model-muncher/commit/090769476b52e1e81b38677490d64d5d0c3fad3b))
* **experimentaltab:** add experimental tab with lazy loading for settings page ([fefcf0c](https://github.com/robsturgill/3d-model-muncher/commit/fefcf0ca57e0898745a0597a59cd9e28d9cf1397))
* **settings:** add unmapped categories feature to display and add categories from model metadata ([6ce5c89](https://github.com/robsturgill/3d-model-muncher/commit/6ce5c89c226f75742a0e00a8b9035e3ac30065ea))

# [0.8.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.7.1...v0.8.0) (2025-09-17)


### Bug Fixes

* centralize license types with constant, update components, unknown values will display for edit ([a4a1a38](https://github.com/robsturgill/3d-model-muncher/commit/a4a1a38797ffeb5f87eff552d60352e7d250f192))
* restore remove tags from edited model in ModelDetailsDrawer ([2b05dc9](https://github.com/robsturgill/3d-model-muncher/commit/2b05dc9d8cb0c622ce5642678553913c0515a7a2))
* settings default filters now apply on reload, sets active filters in UI ([8d5b43d](https://github.com/robsturgill/3d-model-muncher/commit/8d5b43d61b518ff1dc74714c13d3f2385691891d))


### Features

* add designer field to model and update related components ([7d14bb7](https://github.com/robsturgill/3d-model-muncher/commit/7d14bb79fbb4d2111995daa0515e58467efc4d49))
* add dropdown for related files download in ModelCard component ([796f085](https://github.com/robsturgill/3d-model-muncher/commit/796f08542a10ca14616a41df91dc53d2c3e64eb9))
* can add related files to a model, validation and saving enhancements ([65f7af6](https://github.com/robsturgill/3d-model-muncher/commit/65f7af6f89e5a0323d36404b70c9c0c038d55751))

## [0.7.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.7.0...v0.7.1) (2025-09-16)


### Bug Fixes

* added missing icons to filter sheet ([7f6e97f](https://github.com/robsturgill/3d-model-muncher/commit/7f6e97f113fbf4c0d4609509cdbfbde84a6bf94e))
* clarify processed item count display in settings page ([0bebd94](https://github.com/robsturgill/3d-model-muncher/commit/0bebd94b4d629b433bfca2877f4e7871eca1d0a9))
* correct uncategorized icon ([a9aea87](https://github.com/robsturgill/3d-model-muncher/commit/a9aea8768cac3452cde88e81893b57f471d46b6c))
* enhance debugging and sanitization of jsonFilePath in BulkEditDrawer ([29634a2](https://github.com/robsturgill/3d-model-muncher/commit/29634a2cf266635adf5f93c177f5dadc7023086f))
* enhance file integrity result handling and status display counts ([4afd439](https://github.com/robsturgill/3d-model-muncher/commit/4afd439d4f7aaf3ba8d2ed69c0aecaea4709c294))
* enhance logging by adding sanitization and truncating large outputs ([8f12a8f](https://github.com/robsturgill/3d-model-muncher/commit/8f12a8f48915f31586e384f92f7d5983a400da29))
* enhance model saving logic to handle corrupt files and normalize tags ([3450058](https://github.com/robsturgill/3d-model-muncher/commit/3450058c3812888930a51d7e2b9a8a2006754f9b))
* improve handling of file types in settings file integrity actions ([54a91f4](https://github.com/robsturgill/3d-model-muncher/commit/54a91f455c082f0c29cb75c56da25594355b2b10))
* positioning of print status in tag view models dialog ([89a494f](https://github.com/robsturgill/3d-model-muncher/commit/89a494f5b05504faa89607da90ee93567a8ec78d))
* prevent duplicate tags, increase tag display limit in filter sidebar ([67f40cf](https://github.com/robsturgill/3d-model-muncher/commit/67f40cf8092d0b371bf8f22d8ef52f6098173539))

# [0.7.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.6.0...v0.7.0) (2025-09-15)


### Bug Fixes

* fix for react-tree intrinsic type errors ([eb778e4](https://github.com/robsturgill/3d-model-muncher/commit/eb778e4b1f455550bbaebbd5908c64dc561a967b))
* **modelviewer3d:** removed max zoom level ([233d88f](https://github.com/robsturgill/3d-model-muncher/commit/233d88fb51a1eece3832b543dfc286a716d4cbd5))


### Features

* added category deletion, fix renaming issue, fix filtering issue ([bc4fa83](https://github.com/robsturgill/3d-model-muncher/commit/bc4fa83063a687bb0932d9b53cea2d9679395a03)), closes [#12](https://github.com/robsturgill/3d-model-muncher/issues/12)
* added file type filtering for model view ([6cb5fa7](https://github.com/robsturgill/3d-model-muncher/commit/6cb5fa760eb1a212d8b3605ff633b0eb45cacdfe))
* choose icon for category ([d50dd3a](https://github.com/robsturgill/3d-model-muncher/commit/d50dd3a11959b6107e17a731798322e6fdbc9f39))

# [0.6.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.5.2...v0.6.0) (2025-09-15)


### Features

* add shortcut to File Integrity view from Appbar ([a3b6254](https://github.com/robsturgill/3d-model-muncher/commit/a3b6254c2a9906f15783f2ea1ba9a0735f38a549)), closes [#11](https://github.com/robsturgill/3d-model-muncher/issues/11)
* added file scanning and generation actions to top toolbar ([c1968d5](https://github.com/robsturgill/3d-model-muncher/commit/c1968d570e4c54812d3269be56d7b1cf9d7d766d)), closes [#11](https://github.com/robsturgill/3d-model-muncher/issues/11)
* update ModelDetailsDrawer to add model path rearranged sections and display conditionals ([0735177](https://github.com/robsturgill/3d-model-muncher/commit/0735177534e33b7ecce2ef7deaace46e6c95e7bc))

## [0.5.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.5.1...v0.5.2) (2025-09-14)


### Bug Fixes

* docker workflows to streamline build and push steps ([ef26a66](https://github.com/robsturgill/3d-model-muncher/commit/ef26a66396bdcae76cadc2f0f80a50f2e191631c))

## [0.5.1](https://github.com/robsturgill/3d-model-muncher/compare/v0.5.0...v0.5.1) (2025-09-14)


### Bug Fixes

* enhance and streamline image build process ([abfed43](https://github.com/robsturgill/3d-model-muncher/commit/abfed43c0308035a85543ba81b23402be08d36eb))
* update .gitignore for data dir and removed testing config ([139f26b](https://github.com/robsturgill/3d-model-muncher/commit/139f26bfe5909595fbad921a3b176da94ba4db50))

# [0.5.0](https://github.com/robsturgill/3d-model-muncher/compare/v0.4.2...v0.5.0) (2025-09-14)


### Bug Fixes

* list view missing image with ImageWithFallback ([2ea47f6](https://github.com/robsturgill/3d-model-muncher/commit/2ea47f6928922bdbc3786774dc650e430146cb5f))


### Features

* can add categories and updated configuration management and UI preferences handling ([df658de](https://github.com/robsturgill/3d-model-muncher/commit/df658de1cc03a7f62f4583586a97eeae74209c46))

## [0.4.2](https://github.com/robsturgill/3d-model-muncher/compare/v0.4.1...v0.4.2) (2025-09-14)


### Bug Fixes

* placeholder image color toned down for dark theme ([3888588](https://github.com/robsturgill/3d-model-muncher/commit/388858896239f5cab6b8596d2d981e8d121086b0))

# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.4.1] - 2025-09-14

### Fixed
- Fixed Docker build versioning issues with semantic-release dependencies
- Added missing @semantic-release/changelog and @semantic-release/git plugins
- Corrected package version dependencies for Docker production builds

## [0.4.0] - 2025-09-13

### Added
- Automated release and versioning system
- Conventional commit message support
- Automated changelog generation
- Enhanced Docker workflow with better tagging

## [0.3.0] - Previous Release

### Added
- STL filetype support
- Enhanced 3D model processing
- Improved web interface

## [0.2.0] - Previous Release

### Added
- Additional model format support
- Performance improvements

## [0.1.0] - Initial Release

### Added
- Initial release of 3D Model Muncher
- Support for 3MF file formats
- Web-based model viewer using Three.js
- Express.js backend server
- Docker containerization
- Unraid template support
