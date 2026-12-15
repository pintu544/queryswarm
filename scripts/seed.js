import {ensureDatabases} from '../src/db.js';console.log(ensureDatabases(process.env.DATA_DIR||'data'));
