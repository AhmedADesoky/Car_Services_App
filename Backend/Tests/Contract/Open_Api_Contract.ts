import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Ajv2020, { AnySchemaObject, ValidateFunction } from 'ajv/dist/2020';

const yaml = require('js-yaml') as { load(input: string): Service_Open_Api };

type Response_Contract = { content: Record<string, { schema: AnySchemaObject }> };
type Service_Open_Api = {
  components: {
    responses: Record<string, Response_Contract>;
    schemas: Record<string, AnySchemaObject>;
  };
  paths: Record<string, Record<string, { responses: Record<string, Response_Contract | { $ref: string }> }>>;
};

const contract = yaml.load(readFileSync(join(__dirname, '../../../Api_Contract/Open_Api.yaml'), 'utf8'));
const validator = new Ajv2020({ strict: false, validateFormats: false });
const compiled = new Map<string, ValidateFunction>();

export function assertApiResponse(
  method: 'delete' | 'get' | 'patch' | 'post' | 'put',
  path: string,
  response: { status: number; body: unknown; headers: Record<string, string | undefined> },
) {
  const key = `${method}:${path}:${response.status}`;
  const declared = contract.paths[path]?.[method]?.responses[String(response.status)];
  const referencePrefix = '#/components/responses/';
  const responseContract =
    declared && '$ref' in declared
      ? contract.components.responses[declared.$ref.replace(referencePrefix, '')]
      : declared;
  const mediaType = response.headers['content-type']?.split(';')[0];
  const schema = mediaType && responseContract?.content[mediaType]?.schema;
  if (!schema) throw new Error(`Missing ${mediaType ?? 'Content-Type'} response contract for ${key}`);
  const validate = compiled.get(key) ?? validator.compile({ ...schema, components: contract.components });
  compiled.set(key, validate);
  if (!validate(response.body)) {
    const rejected = validate.errors
      ?.map(({ instancePath, keyword }) => `${instancePath || '/'} ${keyword}`)
      .join(', ');
    throw new Error(`Response does not match ${key} (${rejected})`);
  }
  if (mediaType === 'application/problem+json' && (response.body as { status: number }).status !== response.status) {
    throw new Error(`Problem status does not match ${key}`);
  }
}
