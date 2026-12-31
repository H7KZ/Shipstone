# Examples

Each folder holds a `shipwright.json`. Copy it, add `supported-versions.json`, and change these lines of
[templates/release.yml](../templates/release.yml):

| Example | Build step | Checksum and upload paths |
|---|---|---|
| maven-plugin | `mvn -B clean package` | `target/*.jar` |
| gradle-plugin | `./gradlew build` | `build/libs/*.jar` |
| fabric-mod | `./gradlew build` | `build/libs/*.jar` (leave out `-sources`) |
| neoforge-mod | `./gradlew build` | `build/libs/*.jar` |

A mod needs `environment`; `detect` offers a new Minecraft version once every loader you list has it.
