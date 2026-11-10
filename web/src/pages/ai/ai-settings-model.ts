export interface AiSettingsForm {
  baseUrl: string;
  model: string;
  thinkingOverride: string;
  thinkingMode: string;
  threshold: string;
}

export const EMPTY_AI_SETTINGS_FORM: AiSettingsForm = {
  baseUrl: '',
  model: '',
  thinkingOverride: 'none',
  thinkingMode: '',
  threshold: '',
};
