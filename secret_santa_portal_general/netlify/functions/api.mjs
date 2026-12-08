import { PassThrough } from 'node:stream';
import serverHandler from '../../server.js';

export const config = {
  path: ['/api/*', '/health'],
};

export default async function handler(req, context) {
  const url = new URL(req.url);
  const method = (req.method || 'GET').toUpperCase();

  let rawBody = null;
  if (method !== 'GET' && method !== 'HEAD') {
    const arrBuf = await req.arrayBuffer();
    if (arrBuf.byteLength > 0) {
      rawBody = Buffer.from(arrBuf);
    }
  }

  const nodeReq = new PassThrough();
  nodeReq.url = url.pathname + url.search;
  nodeReq.method = method;

  const headers = {};
  req.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });
  if (!headers.host) {
    headers.host = url.host;
  }
  if (!headers['x-forwarded-proto']) {
    headers['x-forwarded-proto'] = url.protocol.replace(/:$/, '');
  }
  if (!headers['x-forwarded-for'] && context?.ip) {
    headers['x-forwarded-for'] = context.ip;
  }
  nodeReq.headers = headers;
  nodeReq.socket = {
    remoteAddress: '127.0.0.1',
    encrypted: url.protocol === 'https:',
  };

  // Keep buffered body in paused mode until readJsonBody() attaches listeners
  nodeReq.end(rawBody || undefined);

  return new Promise((resolve) => {
    let settled = false;
    let statusCode = 200;
    const responseHeaders = new Headers();
    const chunks = [];

    const finish = () => {
      if (settled) return;
      settled = true;
      const noBodyStatus =
        method === 'HEAD' || statusCode === 204 || statusCode === 304;
      const body =
        noBodyStatus || chunks.length === 0 ? null : Buffer.concat(chunks);
      resolve(
        new Response(body, {
          status: statusCode,
          headers: responseHeaders,
        })
      );
    };

    const nodeRes = {
      headersSent: false,
      getHeader(name) {
        return responseHeaders.get(name);
      },
      setHeader(name, value) {
        if (Array.isArray(value)) {
          responseHeaders.delete(name);
          for (const item of value) {
            responseHeaders.append(name, String(item));
          }
        } else if (name.toLowerCase() === 'set-cookie') {
          responseHeaders.append(name, String(value));
        } else {
          responseHeaders.set(name, String(value));
        }
      },
      writeHead(code, headerMap) {
        statusCode = Number(code) || 200;
        if (headerMap && typeof headerMap === 'object') {
          for (const [k, v] of Object.entries(headerMap)) {
            if (v !== undefined) {
              nodeRes.setHeader(k, v);
            }
          }
        }
        nodeRes.headersSent = true;
        return nodeRes;
      },
      write(chunk) {
        nodeRes.headersSent = true;
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        return true;
      },
      end(chunk) {
        nodeRes.headersSent = true;
        if (chunk !== undefined && chunk !== null) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
        }
        finish();
      },
    };

    Promise.resolve()
      .then(() => serverHandler(nodeReq, nodeRes))
      .catch((err) => {
        console.error('Netlify function error:', err);
        if (!nodeRes.headersSent) {
          statusCode = 500;
          responseHeaders.set('Content-Type', 'application/json; charset=utf-8');
          chunks.length = 0;
          chunks.push(Buffer.from('{"error":"Internal server error"}'));
        }
        finish();
      });
  });
}
