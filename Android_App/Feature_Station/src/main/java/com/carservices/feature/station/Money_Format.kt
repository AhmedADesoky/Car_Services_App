package com.carservices.feature.station

/** Kuwaiti dinar has 1000 fils: amounts are kept in fils and shown with 3 decimals, e.g. 16000 -> "16.000 KWD". */
fun kwd(fils: Int, arabic: Boolean = false): String = kwd(fils.toLong(), arabic)

fun kwd(fils: Long, arabic: Boolean = false): String {
    val n = "%,.3f".format(fils / 1000.0)
    return if (arabic) "$n د.ك" else "$n KWD"
}
