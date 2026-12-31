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
