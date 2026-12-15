# MCP Registry publishing and privacy

The official MCP Registry name is `ai.zens/call-grokbot`. Ownership is verified
through the `zens.ai` domain using DNS authentication. Registry authentication
does not use a personal GitHub login or a GitHub Actions workflow.

The public listing contains the server name, description, package and version,
the website `https://zens.ai`, and the organization repository
`https://github.com/ZensHQ/call-grokbot`.
Project and package authorship is Zens AI, with contact email `hello@zens.ai`.
Domain authentication avoids adding a personal GitHub username to the Registry
namespace. It is not a guarantee of anonymity: existing public repository,
package, domain, or third-party records can still reveal associations.

## Release versions

The packaged `server.json` targets Registry metadata version `0.1.5` and npm
package `0.1.4`. The Codex and Claude Code plugins both pin the `0.1.4` tarball.
Publishing to npm does not update the Registry listing. Registry metadata
versions are immutable and can differ from the executable package version.

Registry installers need Node.js 22.13+ and the official Cursor CLI. Before
starting the server, complete browser login in a terminal:

```sh
npx --yes https://registry.npmjs.org/call-grokbot/-/call-grokbot-0.1.4.tgz login
npx --yes https://registry.npmjs.org/call-grokbot/-/call-grokbot-0.1.4.tgz doctor
```

The service uses local stdio transport. It does not provide a public HTTP MCP
endpoint. Browser credentials stay with the official Cursor CLI; no API key is
required for the default configuration.

## Maintainer publishing process

1. Keep `package.json`'s `mcpName` equal to `server.json`'s `name`. For executable
   changes, publish a new npm version and update the corresponding package
   version in `server.json`. For metadata-only changes, increase `server.json`'s
   top-level version while keeping the existing npm package version.
2. Run lint, tests, type checking, and an npm package review. Verify the packed
   files contain no credentials, personal account identifiers, or local paths.
3. If the referenced npm version is new, publish the reviewed package to npm.
   For metadata-only updates, reuse the existing published package. Confirm the
   public package contains the expected `mcpName`, version, author, and repository.
4. Use the official `mcp-publisher` CLI and DNS authentication for `zens.ai`.
   Store the Ed25519 private key outside the checkout in a private directory
   (mode `0700`) and its file with mode `0600`. Never paste the private key into
   chat, publish it in DNS, or include it in a commit or npm package.
5. DNS must contain a TXT record at the domain apex, `zens.ai`, with the form
   `v=MCPv1; k=ed25519; p=<base64 public key>`. Preserve other DNS records.
6. Run `mcp-publisher validate server.json`, then `mcp-publisher publish server.json`.
7. Read the public version endpoint and compare the returned metadata with the
   reviewed `server.json`. Check that no personal GitHub username was added.

The Registry only stores metadata. npm stores the executable package. Publishing
one does not publish the other. Registry metadata is public and may be mirrored.

Official references:

- [Publishing guide](https://modelcontextprotocol.io/registry/quickstart)
- [Domain authentication](https://modelcontextprotocol.io/registry/authentication)
- [Server metadata](../server.json)
