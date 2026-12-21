import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {createServer} from 'node:http'
import {once} from 'node:events'
import {mkdtemp, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {test} from 'node:test'
import {promisify} from 'node:util'

const execFileAsync = promisify(execFile)

test('validate and export find registrations on later Canvas pages', async (t) => {
    const configDir = await mkdtemp(path.join(tmpdir(), 'lti-pagination-'))
    t.after(() => rm(configDir, {recursive: true, force: true}))
    const template = path.join(configDir, 'template.json')
    const requests = []
    let baseUrl
    const server = createServer((req, res) => {
        requests.push(req.url)
        res.setHeader('content-type', 'application/json')
        let body
        switch (req.url) {
            case '/admin/tools/ltiRegistrationId:example':
                body = {id: 'registration', lti: {clientId: '123'}, proxy: {clientId: '456'}}
                break
            case '/api/v1/accounts/1/developer_keys':
                res.setHeader('link', `<${baseUrl}/accounts/1/developer_keys?page=2>; rel="next"`)
                body = [{id: 'other'}]
                break
            case '/api/v1/accounts/1/developer_keys?page=2':
                body = [
                    {id: '123', name: 'LTI key', tool_configuration: {title: 'Example'}},
                    {id: '456', name: 'API key', scopes: ['scope']}
                ]
                break
            case '/api/v1/accounts/42/external_tools':
                res.setHeader('link', `<${baseUrl}/api/v1/accounts/42/external_tools?page=2>; rel="next"`)
                body = []
                break
            case '/api/v1/accounts/42/external_tools?page=2':
                body = [{id: 'tool', developer_key_id: '123'}]
                break
            default:
                res.statusCode = 404
                body = {error: 'Unexpected request'}
        }
        res.end(JSON.stringify(body))
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
    baseUrl = `http://127.0.0.1:${server.address().port}`

    const env = {
        ...process.env,
        HOME: configDir,
        NODE_CONFIG: JSON.stringify({
            canvas_url: baseUrl,
            canvas_token: 'token',
            canvas_account_id: '42',
            tool_support_url: baseUrl,
            tool_support_username: 'user',
            tool_support_password: 'password',
            lti_registration_id: 'example'
        })
    }

    const validate = await execFileAsync(process.execPath, ['bin/index.js', 'validate', '--json', '--template', template], {env})
    const summary = JSON.parse(validate.stdout)
    assert.equal(summary.action, 'validated')
    assert.equal(summary.developerKeys.lti.id, '123')
    assert.equal(summary.developerKeys.api.id, '456')
    assert.equal(summary.externalTools.lti.id, 'tool')

    const exported = await execFileAsync(process.execPath, ['bin/index.js', 'export', '--template', template], {env})
    const config = JSON.parse(exported.stdout)
    assert.equal(config.toolReg.id, 'registration')
    assert.equal(config.ltiKey.tool_configuration.settings.title, 'Example')
    assert.equal(config.apiKey.developer_key.name, 'API key')
    assert.deepEqual(requests, [
        '/admin/tools/ltiRegistrationId:example',
        '/api/v1/accounts/1/developer_keys',
        '/api/v1/accounts/1/developer_keys?page=2',
        '/api/v1/accounts/42/external_tools',
        '/api/v1/accounts/42/external_tools?page=2',
        '/admin/tools/ltiRegistrationId:example',
        '/api/v1/accounts/1/developer_keys',
        '/api/v1/accounts/1/developer_keys?page=2'
    ])
})
