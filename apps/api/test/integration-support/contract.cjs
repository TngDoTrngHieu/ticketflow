const { resolve } = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const Ajv = require('ajv');
const addFormats = require('ajv-formats');

const root = resolve(__dirname, '../../../../packages/contracts');
const validator = new Ajv({ strict: true });
addFormats(validator);
const specs = new Map();
const run = promisify(execFile);

async function assertResponse(contract, path, method, response) {
  if (!specs.has(contract)) {
    const args = [resolve(__dirname, 'resolve-contract.mjs'), resolve(root, contract)];
    specs.set(contract, run(process.execPath, args, { timeout: 5000 }).then(({ stdout }) => JSON.parse(stdout)));
  }
  const spec = await specs.get(contract);
  const type = response.headers['content-type']?.split(';')[0];
  const schema = spec.paths[path]?.[method]?.responses[response.status]?.content?.[type]?.schema;
  if (!schema) throw new Error(`No schema for ${method.toUpperCase()} ${path} ${response.status} ${type}`);
  const validate = validator.compile(schema);
  if (!validate(response.body)) throw new Error(validator.errorsText(validate.errors));
}

module.exports = { assertResponse };
