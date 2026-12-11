/* TVBox 体检视图契约（纯常量）。 */
import {
  arr,
  bool,
  int,
  obj,
  str,
  CHECK_RUN_VIEW_REF,
  BOOK_SOURCE_PARSE_ERROR,
} from './b3c-view-common.js';
export const TVBOX_SUMMARY_RESPONSE = obj(
  {
    data: obj(
      {
        resources: int({ minimum: 0 }),
        totalResources: int({ minimum: 0 }),
        multiRepoResources: int({ minimum: 0 }),
        targets: int({ minimum: 0 }),
        passed: int({ minimum: 0 }),
        suspect: int({ minimum: 0 }),
        unknown: int({ minimum: 0 }),
        unchecked: int({ minimum: 0 }),
        lastCheckedAt: str(),
        lastRun: { anyOf: [CHECK_RUN_VIEW_REF, { type: 'null' }] },
        activeRun: { anyOf: [CHECK_RUN_VIEW_REF, { type: 'null' }] },
        parseErrors: arr(BOOK_SOURCE_PARSE_ERROR),
        autoEnabled: bool(),
        templateResources: int({ minimum: 0 }),
        limits: obj({
          maxResources: int({ minimum: 1 }),
          maxTargets: int({ minimum: 1 }),
          concurrency: int({ minimum: 1 }),
          hostIntervalMs: int({ minimum: 0 }),
          requestTimeoutMs: int({ minimum: 1 }),
          runBudgetMs: int({ minimum: 1 }),
          samplePerList: int({ minimum: 1 }),
          sampleMax: int({ minimum: 1 }),
        }),
      },
      [
        'resources',
        'totalResources',
        'multiRepoResources',
        'targets',
        'passed',
        'suspect',
        'unknown',
        'unchecked',
        'lastCheckedAt',
        'lastRun',
        'activeRun',
        'parseErrors',
        'autoEnabled',
        'templateResources',
        'limits',
      ],
    ),
  },
  ['data'],
);

export const TVBOX_PREVIEW_REQUEST = {
  type: 'object',
  additionalProperties: false,
  properties: {
    config: { anyOf: [{ type: 'object' }, { type: 'string' }] },
    content: { anyOf: [{ type: 'object' }, { type: 'string' }] },
  },
};

export const TVBOX_PREVIEW_RESPONSE = obj(
  {
    data: obj(
      {
        preview: obj(
          {
            config: obj({ urls: arr(obj({ name: str(), url: str() }, ['name', 'url'])) }, ['urls']),
            urls: arr(
              obj({ name: str(), url: str(), resourceName: str(), multiRepo: bool() }, [
                'name',
                'url',
                'resourceName',
                'multiRepo',
              ]),
            ),
            stats: obj({
              sources: int({ minimum: 0 }),
              resources: int({ minimum: 0 }),
              enabledResources: int({ minimum: 0 }),
              singleResources: int({ minimum: 0 }),
              multiRepoResources: int({ minimum: 0 }),
              multiRepoChildren: int({ minimum: 0 }),
              urls: int({ minimum: 0 }),
              bytes: int({ minimum: 0 }),
              sourceErrors: int({ minimum: 0 }),
            }),
            warnings: arr(str()),
            sourceErrors: arr(obj({ name: str(), message: str() }, ['name', 'message'])),
            sources: arr(
              obj({
                name: str(),
                kind: str(),
                enabled: bool(),
                multiRepo: bool(),
                urls: int({ minimum: 0 }),
                bytes: int({ minimum: 0 }),
              }),
            ),
            bytes: int({ minimum: 0 }),
          },
          ['config', 'urls', 'stats', 'warnings', 'sourceErrors', 'sources', 'bytes'],
        ),
      },
      ['preview'],
    ),
  },
  ['data'],
);
