import { config, relay } from './server.js'
const settings = config()
const service = relay(settings)
service.server.listen(settings.port, settings.host)
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, service.close)
