# Security

## Report a problem

Use GitHub's private vulnerability reporting on this repository (Security → Report a vulnerability). Please do not open
a public issue for it.

## How it is built

- No runtime dependencies.
- Tokens are sent only to a fixed list of hosts, over https, and redirects are not followed with them. They are removed
  from log lines and error messages.
- The job that builds your project gets no store token. The publish job accepts only files whose checksum the build job
  wrote, and checks the version inside the jar.
- The templates pin actions by commit, use no `pull_request_target`, and pass no untrusted text into a shell.
- Text from stores is treated as data: it is compared and shown, never executed.

## What you should know

- Anyone who can push to your default branch can change the workflows. Protect the branch; a required reviewer on the
  `release` environment adds a second stop.
- Pin this action by commit SHA and read the difference before moving the pin.
- CurseForge tokens cannot be limited to one project.

## The signatures in your release notes

The GitHub release carries a hidden HTML comment (base64 JSON) with the publish state: which store has which file, and,
for each file, its SHA-256 and one HMAC-SHA256 per store token over the repository, tag, file name and SHA-256. It is
public if the repository is. It lets a later run refuse a file that no holder of a store token put there.

- Somebody who already has a token can use the signature to confirm that it was the one in use.
- It does not practically reveal a token: the tokens are long random strings, far beyond guessing.
- After you renew a token, an unfinished release still verifies through the other stores' tokens. If all of them were
  renewed, or there is only one store, resuming stops with a message: compare the file, delete the release, publish again.
