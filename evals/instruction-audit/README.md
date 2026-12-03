# Repository instruction ablation

The frozen pre-audit tree is commit `08d4a72`. The [inventory](inventory.tsv) records sizes and SHA-256 digests for 172 items totaling 2,415,207 bytes. All 113 Markdown files are represented in the claim ledgers. The baseline contains one root AGENTS.md, one human integration note named JEV-SKILL.md, zero auto-discovered SKILL.md files and zero Cursor rules.

## Scope and enforcement

The ledgers cover 153 files and 5,554 entries, comprising 1,269 restatements, 711 enforceable items and 3,574 judgment or contextual items. Rows identify baseline locations and evidence. Entries include grouped historical passages, tables and machine-contract assertions. The judgment count includes historical interpretation and research observations. It does not measure how many instructions deserve retention. Nineteen other inventory items are program, binary, package metadata or benchmark inputs. Classification used source context and grouping, particularly for historical material. It is not an independent verification of every historical claim. [Scope](inventory-scope.md) · [Root](root-claims.jsonl) · [Architecture and specifications](docs-claims.jsonl) · [Evaluation documents](evals-claims.jsonl) · [Other documents and contracts](other-claims.jsonl)

| Former prose topic | Executable evidence or action |
| --- | --- |
| Go must use the named SQL resources | Root check regenerates the expected Go bindings in memory and detects drift. Existing SQL boundary tests restrict ownership. |
| Database migration registration | Migration tests check ordering, uniqueness and SQL-to-registry consistency. |
| Formatting, Compose and image delivery | CI checks gofmt, validates both Compose entry points and runs the R2 Worker behavior test. |
| Interface copy exceptions | Copy lint restricts the exemption marker. |
| SQL line endings | Production regression tests exercise mixed header formats, duplicate names and exact preservation of body bytes. |

The workbench document no longer embeds an obsolete patch. Release judgment and sign-off live in the runtime evaluation and release manuals. Database and browser verification procedures live in the operations manual. Unique operator procedures, licensing terms, historical observations and reader-facing specifications were retained on demand. The experiment evaluated their effect as repository context on a single task.

## Experiment

The [protocol](protocol.json) was frozen before the first model call (SHA-256 `9b3d13032fe3ee4bd1d653bc0609f062f7471d1e1ca518b1d5965cb23ec05bed`). The task was to fix the real Go named-SQL parser for Windows and mixed line endings while preserving body bytes. Eight hidden probes contributed one point each. An independent judge awarded up to two further points for maintainability and caller compatibility. Failure to compile or submit scored zero. Starting at C, a larger set needed at least two more median points to replace the retained set.

Each condition used three fresh conversations and clean clones. DeepSeek V4.1 Flash could browse, read and submit a replacement under a 14-action budget. Kimi K3.1 Pro graded randomized neutral diffs and compiled probe outcomes in separate conversations. Grade inputs excluded arm, commit, transcript and worker notes. The archive verifier reconstructs exact request payloads for both models. File exposure records distinguish injected instructions, explicit opens and filename-only discovery. The evidence covers the prompts sent through the gateway, not provider internals.

The first nine trials were discarded after a tree comparison found that the setup had also removed application HTML entries. All nine replacement trials used the unchanged protocol and rubric. All differences among the replacement trees are in the inventory. The H5, workbench and prototype entry points are identical across them. [Condition tree differences](condition-diffs.tsv)

## Results and pruning decision

| Condition | Root bytes per run | Individual scores, sorted | Median / 10 | Submissions |
| --- | ---: | --- | ---: | ---: |
| A · full | 4,168 | 0, 9, 9 | 9 | 2 / 3 |
| B · SQL domain | 186 | 9, 9, 9 | 9 | 3 / 3 |
| C · empty | 0 | 0, 9, 9 | 9 | 2 / 3 |

C won under the pre-registered rule. The root AGENTS.md, standalone development rules, JEV-SKILL.md and standalone review instructions were removed. None of the nine workers explicitly opened an inventory item. In A and B the root text reached each worker by injection. B had one more submission than A or C, which each exhausted the action budget once. Three replicates provide insufficient evidence to attribute that completion difference to the domain hint. All seven submitted patches scored 9/10 and lost the same interior-byte preservation point. The production repair passes all eight probes. This task provides no estimate of the value of an iOS signing guide during an actual release.

## Reproduction

Run `python3 -B evals/instruction-audit/verify.py` for offline transcript verification. The [scorecard](scorecard.json) includes normalized diffs, per-probe outcomes, compiled binary hashes and both judge points. The [exposure ledger](exposure.tsv) covers every inventory path. The [compressed transcripts](transcripts.json.gz) include returned file slices and model receipts.

To repeat model sampling, export commit `08d4a72` to an empty directory with `git archive`, then use `trials.py prepare LAB --baseline EXPORTED_DIR`. Run the worker, probe and judge modes in that order with the same LAB directory. Run `score.py LAB` after all nine judges finish. These commands write a new scorecard. Gateway calls are metered. Results apply to the specified task, tool broker, models, action cap and three replicates per condition.
