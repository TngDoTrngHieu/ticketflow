import SwaggerParser from '@apidevtools/swagger-parser';

const spec = await SwaggerParser.dereference(process.argv[2], { resolve: { http: false } });
process.stdout.write(JSON.stringify(spec));
