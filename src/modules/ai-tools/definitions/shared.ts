export const SITE_PROPERTIES = {
  key: { type: 'string', description: '站点唯一标识，只含字母数字下划线；省略时自动生成' },
  name: { type: 'string', description: '站点显示名称' },
  type: {
    type: 'integer',
    enum: [0, 1, 3],
    description: '0=XML 聚合接口，1=JSON 聚合接口（苹果CMS 常用），3=Spider 类',
  },
  api: {
    type: 'string',
    description: 'type 0/1 填完整 http(s) 采集接口；type 3 填 csp_ 类名或脚本地址',
  },
  searchable: { type: 'integer', enum: [0, 1] },
  quickSearch: { type: 'integer', enum: [0, 1] },
  filterable: { type: 'integer', enum: [0, 1] },
  ext: { type: 'string', description: 'Spider 扩展参数，普通 CMS 站点留空' },
  logo: { type: 'string', description: '站点图标 http(s) 地址' },
};

export const LIVE_PROPERTIES = {
  name: { type: 'string', description: '直播频道或分组名称' },
  url: { type: 'string', description: '直播源 http(s) 地址（m3u8/txt 等）' },
  logo: { type: 'string' },
  epg: { type: 'string', description: 'EPG 接口地址' },
};
