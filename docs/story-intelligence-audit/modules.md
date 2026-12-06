# Agent 源码索引

范围为该提交 apps/agent/src 的全部 60 个文件。链接给出实现入口或导出值的定义位置。最后一列按静态 import 声明列出同目录依赖，排除整条 import type。分组用于导航，实际运行路径见 [运行时审计](story.md) 和 [架构总览](README.md)。

## 模型、制作和共享支持

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [art-direction.ts](../../apps/agent/src/art-direction.ts) | [artPlacements](../../apps/agent/src/art-direction.ts#L4)、[identityConstraint](../../apps/agent/src/art-direction.ts#L20)、[layoutArtifacts](../../apps/agent/src/art-direction.ts#L47) | — |
| [bebop-portraits.ts](../../apps/agent/src/bebop-portraits.ts) | [portraits](../../apps/agent/src/bebop-portraits.ts#L2) | — |
| [bebop-scope.ts](../../apps/agent/src/bebop-scope.ts) | [resolveBeats](../../apps/agent/src/bebop-scope.ts#L144) | — |
| [configured-sources.ts](../../apps/agent/src/configured-sources.ts) | [readConfiguredOfficial](../../apps/agent/src/configured-sources.ts#L24) | — |
| [content-config.ts](../../apps/agent/src/content-config.ts) | [contentConfig](../../apps/agent/src/content-config.ts#L30)、[officialOpenAIConfig](../../apps/agent/src/content-config.ts#L58) | model-endpoint |
| [content-provider.ts](../../apps/agent/src/content-provider.ts) | [contentProvider](../../apps/agent/src/content-provider.ts#L11)、[registerDurableContent](../../apps/agent/src/content-provider.ts#L61) | content-config、model-api |
| [durable-content.ts](../../apps/agent/src/durable-content.ts) | [PinnedModelUnavailable](../../apps/agent/src/durable-content.ts#L5)、[submitContentStep](../../apps/agent/src/durable-content.ts#L13) | — |
| [executions.ts](../../apps/agent/src/executions.ts) | [MEDIA_TASK_KIND](../../apps/agent/src/executions.ts#L4)、[ExecutionCounters](../../apps/agent/src/executions.ts#L8)、[readAgentStatus](../../apps/agent/src/executions.ts#L30) | — |
| [legacy-guide-paragraphs.json](../../apps/agent/src/legacy-guide-paragraphs.json) | 原段落配置数据 | — |
| [model-api.ts](../../apps/agent/src/model-api.ts) | [profile](../../apps/agent/src/model-api.ts#L13)、[openUsage](../../apps/agent/src/model-api.ts#L74)、[streamFetch](../../apps/agent/src/model-api.ts#L266) | vision-config、model-endpoint、content-config、media-provider-error |
| [model-endpoint.ts](../../apps/agent/src/model-endpoint.ts) | [modelEndpoint](../../apps/agent/src/model-endpoint.ts#L1) | — |
| [production-model.ts](../../apps/agent/src/production-model.ts) | [runProductionModel](../../apps/agent/src/production-model.ts#L17) | durable-content、content-provider、story-extraction |
| [record.ts](../../apps/agent/src/record.ts) | [isRecord](../../apps/agent/src/record.ts#L1)、[asRecord](../../apps/agent/src/record.ts#L5) | — |
| [request-body.ts](../../apps/agent/src/request-body.ts) | [readRequestText](../../apps/agent/src/request-body.ts#L4) | — |
| [research.ts](../../apps/agent/src/research.ts) | [page](../../apps/agent/src/research.ts#L32)、[research](../../apps/agent/src/research.ts#L92) | durable-content、content-provider、source-fetch、bebop-scope、episode-plan |
| [source-fetch.ts](../../apps/agent/src/source-fetch.ts) | [fetchSourceText](../../apps/agent/src/source-fetch.ts#L1) | — |
| [vision-config.ts](../../apps/agent/src/vision-config.ts) | [visionConfig](../../apps/agent/src/vision-config.ts#L17) | model-endpoint |
| [workbench.ts](../../apps/agent/src/workbench.ts) | [streamWorkbenchRun](../../apps/agent/src/workbench.ts#L57) | request-body、content-provider |

## 分集制作与取证

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [episode-config.ts](../../apps/agent/src/episode-config.ts) | [locateEpisode](../../apps/agent/src/episode-config.ts#L16)、[compileEpisode](../../apps/agent/src/episode-config.ts#L53) | episode-plan |
| [episode-configuration-task.ts](../../apps/agent/src/episode-configuration-task.ts) | [configurationSentence](../../apps/agent/src/episode-configuration-task.ts#L7)、[outlineFingerprint](../../apps/agent/src/episode-configuration-task.ts#L24)、[prepareEpisodeConfiguration](../../apps/agent/src/episode-configuration-task.ts#L79) | episode-config、production-model、research、episode-plan |
| [episode-plan.ts](../../apps/agent/src/episode-plan.ts) | [episodeSources](../../apps/agent/src/episode-plan.ts#L27)、[readEpisodeDocuments](../../apps/agent/src/episode-plan.ts#L44)、[episodeOutline](../../apps/agent/src/episode-plan.ts#L261) | legacy-guide-paragraphs.json、configured-sources、episode-source-rules、source-fetch |
| [episode-source-candidates.ts](../../apps/agent/src/episode-source-candidates.ts) | [learnedSibling](../../apps/agent/src/episode-source-candidates.ts#L41)、[discoverRegisteredCandidates](../../apps/agent/src/episode-source-candidates.ts#L68) | episode-source-rules、source-fetch |
| [episode-source-cli.ts](../../apps/agent/src/episode-source-cli.ts) | 入口顶层执行 | model-api、production-model、episode-source-task |
| [episode-source-discovery.ts](../../apps/agent/src/episode-source-discovery.ts) | [linkedGuideIdentity](../../apps/agent/src/episode-source-discovery.ts#L23)、[siblingOfficial](../../apps/agent/src/episode-source-discovery.ts#L63)、[guideBodySelectors](../../apps/agent/src/episode-source-discovery.ts#L97) | episode-source-rules、episode-source-rules、source-fetch |
| [episode-source-recovery.ts](../../apps/agent/src/episode-source-recovery.ts) | 入口顶层执行 | episode-source-rules、source-fetch、content-provider、content-config、model-api、episode-source-task、episode-source-candidates、episode-source-discovery |
| [episode-source-rules.ts](../../apps/agent/src/episode-source-rules.ts) | [normalizedTitle](../../apps/agent/src/episode-source-rules.ts#L10)、[maximumSourceLength](../../apps/agent/src/episode-source-rules.ts#L11)、[checkIndependentSources](../../apps/agent/src/episode-source-rules.ts#L108) | — |
| [episode-source-task.ts](../../apps/agent/src/episode-source-task.ts) | [validateEpisodeSourceProposal](../../apps/agent/src/episode-source-task.ts#L41) | episode-source-rules、episode-source-rules、source-fetch |
| [episode-vision-count.ts](../../apps/agent/src/episode-vision-count.ts) | [countVisionInput](../../apps/agent/src/episode-vision-count.ts#L6) | content-config |

## 读者探索

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [exploration.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts) | [openExploration](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L246)、[handleExploration](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/exploration.ts#L1186) | record、story-intelligence、story-final-brief、story-whole-answer、story-evidence、story-reasoning、story-fidelity、durable-content、request-body、story-runtime-evidence、story-runtime-reasoning、story-runtime-narrative、story-runtime-review、story-runtime-pi、story-runtime-pipeline、story-runtime-wire |

## 增长任务

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [growth-content.ts](../../apps/agent/src/growth-content.ts) | [topics](../../apps/agent/src/growth-content.ts#L2)、[site](../../apps/agent/src/growth-content.ts#L42)、[prepare](../../apps/agent/src/growth-content.ts#L93) | — |
| [growth-rehearsal.ts](../../apps/agent/src/growth-rehearsal.ts) | 入口顶层执行 | growth-content |
| [growth.ts](../../apps/agent/src/growth.ts) | [growthExtension](../../apps/agent/src/growth.ts#L113)、[GrowthInputError](../../apps/agent/src/growth.ts#L117)、[growthCommand](../../apps/agent/src/growth.ts#L129) | growth-content |

## 媒体任务

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [media-provider-error.ts](../../apps/agent/src/media-provider-error.ts) | [mediaRequestId](../../apps/agent/src/media-provider-error.ts#L16)、[mediaProviderFailure](../../apps/agent/src/media-provider-error.ts#L20)、[MediaProviderError](../../apps/agent/src/media-provider-error.ts#L100) | record |
| [media.ts](../../apps/agent/src/media.ts) | [generationPrompt](../../apps/agent/src/media.ts#L368)、[reviewPrompt](../../apps/agent/src/media.ts#L545)、[mediaStatus](../../apps/agent/src/media.ts#L765) | vision-config、media-provider-error、model-api、art-direction、bebop-portraits、executions |

## 服务入口

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [server.ts](../../apps/agent/src/server.ts) | 入口顶层执行 | growth、episode-vision-count、media、model-api、episode-configuration-task、production-model、workbench、research、executions、request-body、exploration、content-provider |

## 领域理解、编排与叙事

| 文件 | 实现锚点（节选） | 同目录依赖 |
| --- | --- | --- |
| [story-alternative.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-alternative.ts) | [checkAlternative](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-alternative.ts#L22) | — |
| [story-causality.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-causality.ts) | [checkCausality](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-causality.ts#L144) | record |
| [story-claim-strength.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-claim-strength.ts) | [checkClaimStrength](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-claim-strength.ts#L36) | — |
| [story-composition.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-composition.ts) | [storyComposerInstructions](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-composition.ts#L32)、[storyCompositionStyleEvidence](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-composition.ts#L136)、[storyCompositionFeedback](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-composition.ts#L301) | record、story-final-review、story-intelligence |
| [story-continuity.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-continuity.ts) | [makeStoryContinuityPlan](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-continuity.ts#L181)、[checkStoryContinuity](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-continuity.ts#L541) | record、story-final-review、story-intelligence |
| [story-evidence.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-evidence.ts) | [STORY_CITATION_LIMIT](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-evidence.ts#L4)、[selectStoryEvidence](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-evidence.ts#L6)、[boundStorySegments](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-evidence.ts#L57) | story-intelligence |
| [story-extract-cli.ts](../../apps/agent/src/story-extract-cli.ts) | 入口顶层执行 | model-api、production-model、story-extraction |
| [story-extraction.ts](../../apps/agent/src/story-extraction.ts) | [promptVersion](../../apps/agent/src/story-extraction.ts#L4)、[extractionPrompt](../../apps/agent/src/story-extraction.ts#L5)、[bindExtraction](../../apps/agent/src/story-extraction.ts#L39) | — |
| [story-fidelity.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-fidelity.ts) | [narrativePlanInstructions](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-fidelity.ts#L21)、[narrativePlanInput](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-fidelity.ts#L30)、[checkNarrativeFidelity](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-fidelity.ts#L140) | record、story-intelligence |
| [story-final-brief.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-final-brief.ts) | [makeStoryBrief](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-final-brief.ts#L23) | story-final-review、story-reasoning |
| [story-final-review.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-final-review.ts) | [finalEditorInstructions](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-final-review.ts#L4)、[finalVerifierInstructions](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-final-review.ts#L16)、[finalVerdict](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-final-review.ts#L70) | record、story-intelligence |
| [story-intelligence.ts](../../apps/agent/src/story-intelligence.ts) | [domainTools](../../apps/agent/src/story-intelligence.ts#L4)、[allowsPublicResearch](../../apps/agent/src/story-intelligence.ts#L48)、[copiesSourcePassage](../../apps/agent/src/story-intelligence.ts#L354) | — |
| [story-joint-operation.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-joint-operation.ts) | [jointOperationIssue](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-joint-operation.ts#L52) | — |
| [story-reasoning.ts](../../apps/agent/src/story-reasoning.ts) | [storyQuestions](../../apps/agent/src/story-reasoning.ts#L19)、[collectionTools](../../apps/agent/src/story-reasoning.ts#L35)、[appliesToDecision](../../apps/agent/src/story-reasoning.ts#L50) | story-intelligence |
| [story-retelling.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-retelling.ts) | [reusedNarrationAt](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-retelling.ts#L5)、[reusesNarration](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-retelling.ts#L76) | — |
| [story-runtime-evidence.ts](../../apps/agent/src/story-runtime-evidence.ts) | [collectRuntimeEvidence](../../apps/agent/src/story-runtime-evidence.ts#L39)、[assessRuntimeEvidence](../../apps/agent/src/story-runtime-evidence.ts#L74)、[buildRuntimeUnderstanding](../../apps/agent/src/story-runtime-evidence.ts#L201) | record、story-understanding-state |
| [story-runtime-narrative.ts](../../apps/agent/src/story-runtime-narrative.ts) | [storyRuntimeReaderSnapshot](../../apps/agent/src/story-runtime-narrative.ts#L41)、[validTimeline](../../apps/agent/src/story-runtime-narrative.ts#L84)、[narrativeStructureIssue](../../apps/agent/src/story-runtime-narrative.ts#L263) | record、story-composition、story-retelling |
| [story-runtime-pi.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pi.ts) | [storyTaskCheckpointStore](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pi.ts#L15) | — |
| [story-runtime-pipeline.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts) | [runRuntimePipeline](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts#L129)、[runtimeDelivery](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-pipeline.ts#L418) | story-intelligence、story-runtime-evidence、story-runtime-reasoning、story-runtime-narrative、story-runtime-review、story-task-runtime、story-causality、story-claim-strength、story-reasoning |
| [story-runtime-reasoning.ts](../../apps/agent/src/story-runtime-reasoning.ts) | [reasonStoryUnderstanding](../../apps/agent/src/story-runtime-reasoning.ts#L74)、[reasoningForTool](../../apps/agent/src/story-runtime-reasoning.ts#L236) | story-understanding-state |
| [story-runtime-review.ts](../../apps/agent/src/story-runtime-review.ts) | [reviewStoryTracks](../../apps/agent/src/story-runtime-review.ts#L43) | story-runtime-narrative、story-evidence |
| [story-runtime-wire.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-wire.ts) | [withStoryRuntimeWire](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-runtime-wire.ts#L125) | — |
| [story-task-runtime.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts) | [STORY_TASK_TRANSITIONS](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L3)、[StoryTaskStageError](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L52)、[runStoryTask](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-task-runtime.ts#L209) | story-understanding-state |
| [story-understanding-state.ts](../../apps/agent/src/story-understanding-state.ts) | [STORY_EVENT_TRANSITIONS](../../apps/agent/src/story-understanding-state.ts#L1)、[canTransitionStoryEvent](../../apps/agent/src/story-understanding-state.ts#L12)、[restoreStoryUnderstandingState](../../apps/agent/src/story-understanding-state.ts#L482) | — |
| [story-whole-answer.ts](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-whole-answer.ts) | [wholeAnswer](https://github.com/bluedao10000/player/blob/7b593f39e9d4a3189c77c4b081a03fe9eefe6a09/apps/agent/src/story-whole-answer.ts#L260) | story-causality、story-continuity、story-composition、story-claim-strength、story-retelling、story-joint-operation、story-alternative、story-evidence、story-final-review、story-intelligence |
