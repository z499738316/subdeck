// 资源类型/行为/协议常量（S6-6b-1 自 src/resources.js 搬入）。
import { LEGADO_BOOK_SOURCE_KIND } from '../../legado/core/index.js';
import { OPML_KIND } from '../../../shared/opml.js';

export const KINDS = ['rules', 'tvbox_json', LEGADO_BOOK_SOURCE_KIND, OPML_KIND, 'raw', 'ai_model'];

export const AI_PROTOCOL_INFO = {
  anthropic: {
    label: 'Anthropic Messages',
    short: 'Anthropic',
    baseHint: 'https://api.anthropic.com',
  },
  openai: {
    label: 'OpenAI Chat Completions',
    short: 'OpenAI',
    baseHint: 'https://api.openai.com/v1',
  },
};

export const BEHAVIORS = ['classical', 'domain', 'ipcidr'];
export const FORMATS = ['text', 'yaml'];
