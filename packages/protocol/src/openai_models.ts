// 对应 codex-rs/protocol/src/openai_models.rs
//
// 原项目 ModelInfo 由 models-manager 维护，字段非常多（输入模态、推理配置、
// 工具模式、上下文窗口等）。阶段一仅需 slug 与上下文窗口用于事件展示。

export interface ModelInfo {
  slug: string;
  context_window: number | null;
}

/**
 * 原项目默认模型来自 codex-rs/models-manager/models.json 中 priority 最高的条目。
 * 阶段一写死该 slug，避免在 TS 中复刻整套模型目录加载逻辑。
 */
export const DEFAULT_MODEL = "gpt-6.3-astra";

/** 阶段一的简化实现：原项目由 ModelsManager::get_model_info 查询目录。 */
export function model_info_for_slug(slug: string): ModelInfo {
  return {
    slug,
    context_window: slug === DEFAULT_MODEL ? 272_000 : null,
  };
}
