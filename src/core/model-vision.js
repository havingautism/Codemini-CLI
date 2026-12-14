import { getAssignedModelProfile } from './model-profiles.js';
import { getEnabledFastModel } from './model-settings.js';

// Whether the configured model takes image input. Codemini has no model
// catalog with modalities, so this follows Web (images are sent) unless the
// config says `model.vision: false` for a text-only model.
export function modelSupportsVision(config = {}) {
  const settings = config?.model;
  if (config?.model_profiles?.enabled && (!config.runtime?.model_profile_id || config.runtime.use_fast_model)) {
    const profile = getAssignedModelProfile(config, config.runtime?.use_fast_model ? 'background' : 'main');
    return profile.vision ?? (settings?.vision !== false && settings?.vision !== 'false');
  }
  const setting = config?.runtime?.use_fast_model && getEnabledFastModel(config)
    ? settings.fast_vision ?? settings.vision : settings?.vision;
  return !(setting === false || setting === 'false');
}

const IMAGE_OMITTED = '[Image omitted because the current model is configured for text only.]';
const IMAGE_PART_TYPES = new Set(['image_url', 'image', 'input_image']);

export function omitModelImages(messages) {
  return messages.map((message) => {
    if (message?.role === 'tool' && message.model_images?.length) {
      const { model_images: _images, ...rest } = message;
      return { ...rest, content: [message.content, IMAGE_OMITTED].filter(Boolean).join('\n') };
    }
    if (!Array.isArray(message?.content) || !message.content.some((part) => IMAGE_PART_TYPES.has(part?.type))) {
      return message;
    }
    const parts = message.content.map((part) => IMAGE_PART_TYPES.has(part?.type)
      ? { type: 'text', text: IMAGE_OMITTED }
      : part);
    const content = parts.every((part) => part?.type === 'text')
      ? parts.map((part) => part.text).filter(Boolean).join('\n')
      : parts;
    return { ...message, content };
  });
}
