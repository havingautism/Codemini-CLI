// Whether the configured model takes image input. Codemini has no model
// catalog with modalities, so this follows Web (images are sent) unless the
// config says `model.vision: false` for a text-only model.
export function modelSupportsVision(config = {}) {
  const setting = config?.model?.vision;
  return !(setting === false || setting === 'false');
}
