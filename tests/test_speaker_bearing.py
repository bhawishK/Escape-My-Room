"""Where a room object is from the commander (#375): in front, behind, left or right, and how far.

Headings turn as three.js turns rotation.y: 0 faces -z, and a positive heading turns left.
"""

import math

from backend.speaker_bearing import Speaker, bearing


def test_facing_minus_z_the_four_sides_are_front_right_behind_left():
    me = Speaker(x=0, z=0, heading=0)
    assert bearing(me, 0, -2).direction == "front"
    assert bearing(me, 2, 0).direction == "right"
    assert bearing(me, 0, 2).direction == "behind"
    assert bearing(me, -2, 0).direction == "left"


def test_turned_left_a_quarter_what_was_on_the_left_is_in_front():
    me = Speaker(x=0, z=0, heading=math.pi / 2)
    assert bearing(me, -2, 0).direction == "front"
    assert bearing(me, 0, -2).direction == "right"


def test_it_is_measured_from_where_the_commander_stands():
    me = Speaker(x=1, z=1, heading=0)
    found = bearing(me, 1, -1.5)
    assert found.direction == "front"
    assert math.isclose(found.distance, 2.5)


def test_it_reads_as_words_with_metres_and_a_lean():
    me = Speaker(x=0, z=0, heading=0)
    assert bearing(me, 0, -1.4).words == "1.4 m in front of you"
    # 30 degrees off straight ahead leans to that side.
    lean = bearing(me, math.sin(math.radians(30)) * 2, -math.cos(math.radians(30)) * 2)
    assert lean.direction == "front"
    assert lean.words == "2.0 m in front of you, a little to your right"
    assert bearing(me, -3, 0).words == "3.0 m to your left"
    assert bearing(me, 0, 0.5).words == "0.5 m behind you"
