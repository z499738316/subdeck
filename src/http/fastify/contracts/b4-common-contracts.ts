/* 3.0-B4 公共契约片段：状态页视图（监控 list meta 与 status-page 管理共用）。 */

export const B4_STATUS_PAGE_VIEW = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled', 'tokenRequired', 'path', 'tokenHint'],
  properties: {
    enabled: { type: 'boolean' },
    tokenRequired: { type: 'boolean' },
    path: { type: 'string' },
    tokenHint: { type: 'string' },
  },
};

export const B4_STATUS_PAGE_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: { data: { $ref: '#/components/schemas/B4StatusPageView' } },
};

export const B4_STATUS_PAGE_UPDATE = {
  type: 'object',
  additionalProperties: false,
  required: ['enabled', 'tokenRequired'],
  properties: {
    enabled: { type: 'boolean' },
    tokenRequired: { type: 'boolean' },
  },
};

export const B4_STATUS_PAGE_TOKEN_REVEAL_RESPONSE = {
  type: 'object',
  additionalProperties: false,
  required: ['data'],
  properties: {
    data: {
      type: 'object',
      additionalProperties: false,
      required: ['token'],
      properties: { token: { type: 'string' } },
    },
  },
};
