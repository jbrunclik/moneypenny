"""`make update SHA=...` puts exactly that commit into production (S11).

Without a SHA it deploys the newest main, so a deploy after someone else's push
shipped commits nobody had looked at (Dec 18 2026).
"""

from tests.unit.shipping.fake_host import World, commit, git, push


def _push_two(world: World) -> tuple[str, str]:
    first = commit(world.checkout, "fix: mine", src__agent__title="two\n")
    second = commit(world.checkout, "fix: theirs", docs__guide="two\n")
    push(world.checkout)
    return first, second


def test_deploys_exactly_the_given_commit(world: World) -> None:
    first, _ = _push_two(world)
    done = world.update(first)
    assert done.returncode == 0, done.stderr
    assert world.deployed() == first
    assert (world.host / ".deploy" / "healthy-sha").read_text().strip() == first


def test_without_the_target_check_a_commit_beyond_main_goes_live(world: World) -> None:
    """The refusals below come from `_check_target`: the same request without it."""
    makefile = world.checkout / "Makefile"
    makefile.write_text(makefile.read_text() + "\n_check_target:\n\t@true\n")
    git(world.checkout, "commit", "-qam", "chore: no check")
    push(world.checkout)
    assert world.update().returncode == 0
    stranger = commit(world.checkout, "fix: only on a branch", src__agent__title="two\n")
    git(world.checkout, "push", "-q", "origin", "HEAD:refs/heads/branch")
    git(world.host, "fetch", "-q")
    world.update(stranger)
    assert world.deployed() == stranger


def test_without_a_sha_it_still_deploys_the_newest_main(world: World) -> None:
    _, second = _push_two(world)
    assert world.update().returncode == 0
    assert world.deployed() == second


def test_refuses_a_commit_that_is_not_on_main(world: World) -> None:
    before = world.deployed()
    unpushed = commit(world.checkout, "fix: never pushed", src__agent__title="two\n")
    done = world.update(unpushed)
    assert done.returncode != 0
    assert "not on origin/main" in done.stdout + done.stderr
    assert world.deployed() == before


def test_refuses_an_older_commit_and_keeps_the_rollback_target(world: World) -> None:
    start = world.deployed()
    first, second = _push_two(world)
    assert world.update(second).returncode == 0
    done = world.update(first)
    assert done.returncode != 0
    assert "make rollback" in done.stdout + done.stderr
    assert world.deployed() == second
    assert (world.host / ".deploy" / "previous-sha").read_text().strip() == start


def test_after_a_rollback_a_commit_behind_the_hosts_main_is_refused(world: World) -> None:
    """The host's main is still at the newest commit, so fast-forwarding to an
    older one would silently deploy the newest."""
    first, second = _push_two(world)
    assert world.update(second).returncode == 0
    git(world.host, "checkout", "-q", "--detach", f"{first}~1")  # what `make rollback` does
    assert world.update(first).returncode != 0
    assert world.deployed() != second


def test_new_migrations_are_backed_up_and_rehearsed_first(world: World) -> None:
    with_migration = commit(world.checkout, "feat: table", migrations__0001_x="x\n")
    commit(world.checkout, "docs: later", docs__guide="two\n")
    push(world.checkout)
    assert world.update(with_migration).returncode == 0
    assert (world.state / "backups.log").read_text() == "backup\nrehearsal\n"


def test_a_migration_that_fails_its_rehearsal_is_not_deployed(world: World) -> None:
    before = world.deployed()
    with_migration = commit(world.checkout, "feat: table", migrations__0001_x="x\n")
    push(world.checkout)
    (world.state / "bad-migration").touch()

    done = world.update(with_migration)

    assert done.returncode != 0
    assert "failed on a copy" in done.stdout + done.stderr
    assert world.deployed() == before
    assert not (world.host / "static" / "assets.new").exists()


def test_no_backup_for_a_migration_beyond_the_given_commit(world: World) -> None:
    first = commit(world.checkout, "fix: mine", src__agent__title="two\n")
    commit(world.checkout, "feat: table", migrations__0001_x="x\n")
    push(world.checkout)
    assert world.update(first).returncode == 0
    assert not (world.state / "backups.log").exists()
