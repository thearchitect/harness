# This machine's configuration

Read before any change. Agents work by the `system-config` skill; what is written here wins over it.

## The user's decisions

What the user chose and why, newest last, in the user's language. An agent adds each decision with
the change it belongs to.

## Machines

- this machine: `machine.nix` names its user, home and system (`homeConfigurations.<user>`)

## Applying and going back

```bash
home-manager switch --flake ~/.config/home-manager -b backup   # apply
home-manager generations                                       # earlier states
home-manager switch --rollback                                 # back to the previous one
```
